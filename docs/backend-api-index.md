# Backend daemon API index

Every HTTP route that `solumd` serves on **`main` at `2db28428`** (2026-12-30), the backend the desktop UI
talks to. This is the UI-wiring reference for the routes merged in the 2026-12-30 batch — **#517–#527, #159,
#476, #600–#608** — and for the older routes they sit beside.

**What was checked, and how.** The route list is read out of the code, not out of older docs:

- every `route(...)` registration in `packages/daemon/src/app.ts` — `grep -o 'route("[A-Z]*", "[^"]*"'
  packages/daemon/src/app.ts | wc -l` → **334 registrations = 333 distinct `Method + Path` pairs**
  (`DELETE /api/conversations/:id` is registered twice, lines 2728 and 2732; dispatch takes the first match, so
  the second is dead);
- the handler behind each one, including the shared request boundary in `app.ts` (`startsPrograms`, the
  `X-Solum-Request`/`X-Solum-Workspace` checks, the recovery-only gate, `managedTask`) and the handler modules
  named under [§2](#2-what-merged-in-this-batch) (`dashboardSummary.ts`, `googleStatus.ts`, `teamRbacRoutes.ts`,
  `cliPermissions.ts`, `layoutRoutes.ts`, `annotationRoutes.ts`, `modelUpdateRoutes.ts`, `taskRouting.ts`,
  `forestGrants.ts`, `forestProposals.ts`, `connectors.ts`, `connectionGrants.ts`, `drivePicker.ts`,
  `pickerConfig.ts`, `modelRoutes.ts`, `modelDeletionGuard.ts`);
- the store constructors under `packages/core/src` for the lazy-schema question (`CREATE TABLE IF NOT EXISTS`
  in a constructor makes a read route run DDL on first call).

Nothing in this document was taken from a route's name alone.

---

## 1. How to read the tables

### 1.1 The boundary every route shares

All routes below sit behind the same local boundary (`handle()` in `packages/daemon/src/app.ts`):

| Check | Result when it fails |
| --- | --- |
| Trusted local HTTP request (`isTrustedLocalHttpRequest`: loopback host, own `Origin` or no `Origin`) | 403 |
| Managed launch (`SOLUM_MANAGED_LAUNCH`): per-launch credential (`allowManagedHttp`, `docs/managed-frontend.md`) | 403/401 before routing |
| Recovery-only mode (database awaits the owner's recovery choice) | 503 for everything except `GET /health`, `GET /api/bootstrap`, `GET /api/backups`, `POST /api/backups/restore`, `DELETE /api/backups/restore/:id`, `POST /api/recovery/continue-empty` |
| `X-Solum-Workspace` (or `?workspace=` for `<audio>`) present but not the open workspace key | 409 "Solum has another workspace open now, or a backup was restored in this one. Nothing was done. Refresh to see it." |
| A `POST` with neither `Content-Type: application/json`, `X-Solum-Request` nor `X-Solum-Workspace` (a browser sends such a one for another website without asking first) | 415 |
| Body is not JSON, or not an object | 400 |
| Unknown path / wrong method | 404 / 405 (`Allow` header) |

Error body: `{ "error": "<message>", ...extra }` (`InputError` 400, `HttpError` 403/404/409/…, `StaleRecordError`
and `StalePageError` add `record` / `page`). A 500 answers `{ "error": "Internal error." }` only.

Two header rules matter for wiring:

- **`X-Solum-Request: 1`** — a browser of any age sends this header for another website only after asking
  `solumd` (CORS preflight), so the header protects against a **foreign browser page** that guessed the loopback
  port. It is a browser-origin / CSRF-style marker, **not authentication of the workspace owner**: a local
  process can set it freely. Only the managed launch credential together with the exact `X-Solum-Workspace`
  distinguishes owner authority (see the next bullet and #607). A route in the table marked **yes** answers 403
  without the header. It is either the `startsPrograms` wrapper (starts programs or loads code — 81 routes) or
  a check inside the handler (the list is in §4.3).
- **Managed authority** (`X-Solum-Request: 1` **and** the managed launch credential **and** an explicit
  `X-Solum-Workspace` equal to the open workspace) — the real owner-authority boundary. Required by the eight
  `/api/task-runs` routes, `GET /api/desktop/context`, `POST /api/records/:id/auto-summary/retry` and the non-GET
  `/api/sync*` routes (which are still behind the product gate below, `DEVICE_SYNC`). A plain
  loopback app call gets 403 "Authenticated workspace … request required." Marked **yes (managed)**.

### 1.2 Columns

| Column | Values |
| --- | --- |
| `X-Solum-Request: 1` | `—` not required · `yes` required (403 without it) · `yes (managed)` required plus managed launch credential + workspace header · `cond.` required only for the noted body field |
| `Read-only` | `read` nothing written, no DDL · `read*` no row written, but the first call may run the store's `CREATE TABLE IF NOT EXISTS` (lazy schema — see §1.3) · `read (records)` a GET that records a snapshot file (`model-updates.json`) when the workspace header matches · `read (sync)` read that may UPDATE queue rows to mirror a decision already made elsewhere · `pure` computes and returns, stores/logs nothing · `write` changes DB/settings/files · `starts` GET that starts a program/sign-in |
| `Sensitive` | `—` ordinary user-data route (returns the user's own records, chats, memory, … by design; no extra claim) · `no secrets` verified: the response carries no token, secret, key or full account address · `masked` account shown only as a masked label · `⚠ token` returns a credential or pairing code for the screen to show once · `⚠ account` includes the provider account address (owner list) · `⚠ sent text` returns the text that left the computer |
| `Issue` | the issue(s) and PR that added or last changed the route on `main` (`—` for the original daemon commit) |

### 1.3 Lazy schema (`read*`)

Several stores create their table in the constructor (`CREATE TABLE IF NOT EXISTS`) the first time a handler
opens them (`TaskRoutingStore` → `task_routing_audit`, `ForestProposals` → `forest_proposals`,
`ConnectorStore` → `connector_accounts`/`connector_services`,
`PickedDriveFiles` → `drive_picked_files`, `CliPermissionStore` → `cli_permission_*`,
`WorkspaceLayoutStore` → `workspace_layouts`). These tables are **not** in `OneDb`'s base schema. A read route
that touches such a store therefore changes `sqlite_schema` on the first call in a fresh workspace even though
it writes no row. Where that is already avoided on `main`, the row says `read`:

- `GET /api/team/rbac` and the stored-policy/`personId` reads of `POST /api/team/rbac/evaluate` probe
  `sqlite_schema` and never install the team schema (#610); a legacy team workspace answers empty instead;
- `GET /api/cli-permissions/probes` reads the table directly (`listProbeHistory`) and never opens the store;
- `GET /api/layouts/presets` opens no store at all;
- `GET /api/dashboard/summary`'s `teamRbac` section probes `sqlite_schema` and creates no team table (#604), and
  its `cliPermissions` section reads the preset and probe tables directly instead of through
  `CliPermissionStore` (#612), so it installs or migrates no CLI schema either.

The **write** routes of `/api/team/rbac/*` still go through `Team.of()` (`requireTeam`), which installs the team
schema on an older team workspace — expected for a write.

---

## 2. What merged in this batch

112 route registrations (111 distinct `Method + Path` pairs — the pair to the dead duplicate of
`DELETE /api/conversations/:id` is one of them) were added to `app.ts` since `0456fd08` (the commit before
#527/#529, #524/#530, #525/#531 and #517/#532 started landing on 2026-12-30; 222 registrations before, 334 now).
The issues this brief names account for **82** of them; the other 29 distinct routes belong to #385 (Home
conversation, Task receipts, auto-summary, timeline context) and #132 (OpenCode free models), merged in the same
window.

| Issue | Routes on `main` | Handler module(s) | PRs |
| --- | --- | --- | --- |
| **#517** One DB task routing | 6 (`/api/tasks/routing/*`, `/api/tasks/:id/routing`) | `taskRouting.ts`, core `db/taskRoutingStore.ts` | #532, #549, #559, #579 |
| **#518 / #519** Layouts | 10 (`/api/layouts/*`) | `layoutRoutes.ts`, core `settings/layoutStore.ts` | #542, #550, #555, #582, #586 |
| **#519** Landing dashboard summary | 1 (`GET /api/dashboard/summary`) | `dashboardSummary.ts` | #571, #602, #603, #604, #612 |
| **#520** Screen annotations | 4 (`/api/annotations/*`) | `annotationRoutes.ts` | #551, #561, #567, #580 |
| **#521** Connectors / Google Workspace / connection grants | 19 (`/api/connectors/*`, `/api/connection-grants/*`) | `connectors.ts`, `googleStatus.ts`, `drivePicker.ts`, `pickerConfig.ts`, `connectionGrants.ts` | #544, #548, #574, #587, #600 |
| **#524** Memory Forest grants & proposal queue | 13 (`/api/forest-grants/*`, `/api/forest-proposals/*`) | `forestGrants.ts`, `forestProposals.ts` | #533, #564, #566 |
| **#525** CLI permission presets | 9 (`/api/cli-permissions/*`) | `cliPermissions.ts` | #547, #562, #576, #606 |
| **#527** New-model suggestions | 13 (`/api/models/suggestions/*`, `/api/models/providers/:id/mute`) | `modelUpdateRoutes.ts` | #536, #569, #584 |
| **#159** Team retrieval policy & team search | 8 (`/api/team/*`) | `teamRbacRoutes.ts` | #594, #599, #605, #610 |
| **#476** Local model deletion guard | 1 new route (`GET /api/models/local/:id/references`) + guard on existing `/api/local-models*` | `modelRoutes.ts`, `modelDeletionGuard.ts` | #597 |

#476 adds no new write route: it wires `installModelDeletionGuard` into the daemon so existing
`GET /api/local-models`, `POST /api/local-models/remove` refuse a delete while a chat, schedule, Task or download
still references the model, and adds the read-only reference list. #523 (core barrels), #526 (research) and #522
(UI hide) added no daemon route.

---

## 3. Route index by area

Each table lists every registered route in the area, new and old, in `app.ts` order.

### 3.1 Health, shell & settings (31)

| Method | Path | `X-Solum-Request: 1` | Read-only | Sensitive | Issue | What it does |
| --- | --- | --- | --- | --- | --- | --- |
| GET | `/health` | — | read | — | — | `{ ok: true, workspaceDir, version }`; answers in recovery-only mode too |
| GET | `/api/bootstrap` | — | read | — | — | Whole app state in one call (workspace key, settings, dashboards + evaluated, home models, memory status, scheduler, inbox/agent services, notices, limits, activity, what this computer can do …); in recovery-only mode only the recovery status |
| GET | `/api/activity` | — | read | — | #342 | Live activity: running/waiting work and recent finished work. `awake` while Solum keeps this Mac from falling asleep (#748) |
| GET | `/api/activity/finished` | — | read | — | #483 | Background work that is over, newest first: Tasks, tasks of outside agents and job runs, 20 at a time. `before` is `next` of the page before |
| GET | `/api/tray-status` | — | read | — | — | State for the menu bar and the icon: workspace key, recording alive, agents busy, how the capture of the screen stands (`off`, `paused`, `waiting`, `recording`), incognito, how many notices nobody has seen |
| GET | `/api/capture` | — | read | — | #11 | How the capture of the screen stands: whether this solumd can do it, the state and why it waits, and what macOS said last |
| PATCH | `/api/capture` | yes | write | — | #11 | `{ on }` gives or ends the yes of the user, `{ paused }` pauses or goes on. The setting alone is no yes |
| POST | `/api/capture/permission` | yes | — | — | #11 | Looks what macOS allows, and with `ask` lets macOS ask the user. Starts a helper for it |
| POST | `/api/capture/freeze` | yes | — | — | #954 | One picture of the screen now, to draw on it and ask, also while recording is off; `ask` lets macOS ask for its permission, and `at` (`{ x, y }`) is a point of the display that is meant. Answers as soon as the picture is there; its text is read after that. Keeps nothing on disk: the answer's `id` names it in memory for half an hour, and a refusal carries one closed `reason` |
| DELETE | `/api/capture/freeze/:id` | yes | — | — | #954 | Forgets such a picture at once, when the overlay closes |
| GET | `/api/meetings/watch` | — | read | — | #13 | What the user has allowed about calls, whether this solumd can notice them, and the call of this moment |
| PATCH | `/api/meetings/watch` | yes | write | — | #13 | One yes or no: `{ notice }`, `{ others }`, or `{ app, own }` for calls of one app without asking |
| POST | `/api/meetings/watch/permission` | yes | — | — | #13 | Looks whether macOS lets Solum hear other apps, and with `ask` lets macOS ask the user. Starts a helper for it |
| POST | `/api/meetings/watch/call` | yes | — | — | #13 | What becomes of the call `id`, once: `what` is `record`, `own` or `no`. `409` when it is over or decided |
| GET | `/api/desktop/context` | yes (managed) | read | — | #385 | Native confirmation proof: `{ workspaceKey }` only when managed authority is present |
| GET | `/api/brief` | — | read | — | — | The morning brief of today as things are now, or `null` |
| POST | `/api/brief/drop` | — | write | — | — | The brief does not speak of `item` again |
| GET | `/api/notices` | — | read | — | — | Notices list |
| POST | `/api/notices/seen` | — | write | — | — | Marks notices seen |
| POST | `/api/passwords/try-again` | yes | write | no secrets | #749 | Asks the keychain once more after it was locked or nobody had answered it, and waits for that, up to a minute. `{ answered }` and the notices. What had waited goes on when it has answered |
| POST | `/api/notices/claim` | — | write | — | #735 | Asks whether this window is the one to show a message about what is due. Yes once for each |
| GET | `/api/doctor` | yes | read | — | — | Setup doctor: runs checks (may start programs) and returns the report, and beside it the whole paths of the AI programs |
| POST | `/api/problem-report` | yes | pure | — | — | Builds the problem report text from the selected parts |
| GET | `/api/privacy-overview` | yes | read | — | #384 | Privacy at a glance: what is here, what can leave, how long kept |
| GET | `/api/telemetry` | — | read | — | #170 | Telemetry preview, local only (nothing is sent in this build): the consent gate, the exact allowlisted field list (`schema`), the next payload while opted in (else `null`), the last payload and send history. Creates no file |
| PUT | `/api/telemetry/consent` | yes | write | — | #170 | Saves or revokes the explicit local telemetry consent `{ share, crash, termsVersion }` (`telemetry.consent` + `privacy.telemetryShare`); revoking deletes the install ID, crash summaries and send history. Nothing is sent |
| POST | `/api/telemetry/install-id/reset` | yes | write | — | #170 | Replaces the random install ID while consent is on; does nothing while it is off. Nothing is sent |
| GET | `/api/settings` | — | read | — | — | `{ settings }` |
| PATCH | `/api/settings` | — | write | — | — | Changes settings (typed patch) |
| POST | `/api/settings/reset` | — | write | — | — | Restores default settings: all, one `section`, or only the `keys` of it that a page of Settings shows |
| GET | `/api/security` | — | read | — | — | Security status (exclusions, gate state) |
| PUT | `/api/security/exclusions` | — | write | — | — | Replaces the exclusion rules |
| POST | `/api/security/test-gate` | — | pure | — | — | Tests the execution gate for a request without running it |
| GET | `/api/usage` | — | read | — | — | Usage and routing history |
| GET | `/api/ai-accounts` | yes | read | app only | #629 | The added accounts of Claude Code, Codex and Grok by name, which one answers, and the programs that keep one login, with the reason. Starts nothing |
| POST | `/api/ai-accounts` | yes | write | app only | #629 | Adds one: `program`, `name` |
| POST | `/api/ai-accounts/choice` | yes | write | app only | #629 | Which `account` answers from the next start on |
| PATCH | `/api/ai-accounts/:id` | yes | write | app only | #629 | Its name |
| DELETE | `/api/ai-accounts/:id` | yes | starts | app only | #629 | Has the program sign out, then deletes the folder. 409 while it works |
| POST | `/api/ai-accounts/:id/status` | yes | starts | app only | #629 | Who is signed in, by the program's own word |
| POST | `/api/ai-accounts/:id/sign-in` | yes | starts | app only | #629 | The program's own sign-in; its state is `/api/onboarding/install` |
| POST | `/api/usage/subscription-quotas` | yes | starts | — | #385 | Refreshes reported subscription quotas (starts the CLI probes of Claude Code, Codex, Grok, Antigravity and Cursor) and lets a whole reading with room end a limit; `automatic: true` needs onboarding finished (409) |
| GET | `/api/onboarding` | — | read | — | #341 | Detects installed CLIs/agents for Setup (no sign-in check) |
| GET | `/api/onboarding/sign-in` | yes | starts | — | #341 | Asks each installed CLI whether it is signed in (starts programs) |
| POST | `/api/agents/check` | — | read | — | — | Read-only MCP server check and tool discovery |
| GET | `/api/models/:id/sign-in` | yes | starts | — | — | Checks a model's sign-in (starts the CLI); a GET with `startsPrograms` since #404 |
| GET | `/api/programs` | yes | starts | — | #752 | Each AI program on this computer: where it is, what it says that it is, its version, the chosen one. Starts each for `--version` |
| PUT | `/api/programs/:command` | yes | write | — | #752 | Which found `path` Solum uses, or null for the first one. 409 for one that is gone or is another program |
| POST | `/api/private-mode/try` | — | pure | — | #292 | Shows what private mode would strip from a text; sends and stores nothing |
| GET | `/api/recovery` | — | read | — | — | Safe mode, unclean-stop marker, what the last stop has cut off, crash log and log of errors |
| PUT | `/api/recovery/safe-mode` | — | write | — | — | Turns safe mode on/off |
| DELETE | `/api/recovery/crashes` | — | write | — | — | Clears the local crash log and the log of errors |
| PUT | `/api/recovery/stop` | — | write | — | — | The app shows the last stop (`as: "told"`), or the user has closed it (`as: "closed"`) |
| POST | `/api/recovery/errors` | yes | write | — | — | Kind and place of an error of the app's window (`{ kind, place }`, nothing else); no workspace needed, and not kept in an incognito session |
| POST | `/api/recovery/continue-empty` | — | write | — | — | Recovery choice: continue with an empty workspace. Allowed in recovery-only mode; there (any non-GET) it needs the managed credential + `X-Solum-Request: 1` + exact `X-Solum-Workspace`, else 403 |

The three `/api/telemetry*` routes (#170 Slice 1) are registered through the `TELEMETRY_ROUTES` spread in `app.ts` rather than literal `route(...)` lines, so the grep count above does not include them. They are local preview and local consent only: this build has no telemetry sender (transport is #134, server #172).

### 3.2 Records, capture, search & timeline (69)

| Method | Path | `X-Solum-Request: 1` | Read-only | Sensitive | Issue | What it does |
| --- | --- | --- | --- | --- | --- | --- |
| GET | `/api/records` | — | read | — | — | Lists records (`ids`, `type`, `status`, `tag`, `q`, `bookmarked`) |
| POST | `/api/records` | — | write | — | — | Creates a record |
| PATCH | `/api/records/:id` | — | write | — | — | Updates a record. `scope` (`one`, `series`) says whom a change of a task that repeats is for |
| POST | `/api/records/:id/skip` | — | write | — | — | Leaves this one time of a task that repeats out, and makes the next one |
| DELETE | `/api/records/:id` | — | write | — | — | Moves a record to the trash |
| POST | `/api/records/:id/summary` | — | write | — | — | Summarizes a meeting record (model call) |
| POST | `/api/records/:id/todos` | — | write | — | — | Makes tasks of chosen to-dos in the summary of a meeting, each once. `details` has another title, person (`who`) or day (`due`) for one |
| POST | `/api/records/:id/todos/undo` | — | write | — | — | Moves such tasks to the trash while they are unchanged |
| GET | `/api/records/:id/auto-summary` | — | read | — | #385 | Meeting auto-summary status (completion + speech progress) |
| POST | `/api/records/:id/auto-summary/cancel` | — | write | — | #385 | Cancels a running auto-summary |
| POST | `/api/records/:id/auto-summary/retry` | yes (managed) | write | — | #385 | Retries a failed transcription/summary (body: `language` only) |
| POST | `/api/records/:id/auto-summary/notice` | — | write | — | #385 | Claims the completion notice for a record |
| GET | `/api/records/:id/saved-note` | — | read | — | #385 | Saved-note state of a chat-saved note (for Undo) |
| POST | `/api/records/:id/saved-note/undo` | — | write | — | #385 | Undoes a chat-saved note |
| GET | `/api/records/:id/changes/:receipt` | — | read | — | #502 | State of one change by the assistant or an agent: `current`, `changed` (with `differs`), `undone`, `trash`, `missing` or `unverified` |
| POST | `/api/records/:id/changes/:receipt/undo` | — | write | — | #502 | Takes back exactly that change while the record is as it left it, 409 otherwise. Asked again, it answers `undone` or `trash` |
| GET | `/api/records/:id/history` | — | read | — | — | A record's change history |
| POST | `/api/records/:id/revert` | — | write | — | — | Reverts a record to an earlier change |
| GET | `/api/trash` | — | read | — | — | Trash list (`q`, `before`, `limit`) |
| DELETE | `/api/trash` | — | write | — | — | Empties the trash |
| POST | `/api/trash/:id/restore` | — | write | — | — | Restores one trashed item |
| DELETE | `/api/trash/:id` | — | write | — | — | Purges one trashed item |
| PUT | `/api/records/:id/bookmark` | — | write | — | — | Sets the bookmark flag |
| DELETE | `/api/records/:id/bookmark` | — | write | — | — | Clears the bookmark flag |
| PUT | `/api/records/:id/part-of/:whole` | — | write | — | — | Links record `:id` as part of `:whole` |
| DELETE | `/api/records/:id/part-of/:whole` | — | write | — | — | Removes that link |
| GET | `/api/attachments/:id/image` | — | read | — | — | Attached picture as a data URL. One that a window cannot show, such as HEIC, is made anew by the packaged Mac app |
| GET | `/api/attachments/:id/reading` | — | write | — | — | How far Solum is with reading the file, and begins it: `kind`, `reading`, `doneMs`/`totalMs` of a long sound, `why` when nothing of it can be read |
| POST | `/api/attachments/:id/reading` | — | write | — | — | Reads it once more, such as a sound in another `language` |
| DELETE | `/api/attachments/:id/reading` | — | write | — | — | Stops reading it |
| GET | `/api/attachments/:id/text` | — | write | — | — | All that was read in the file (`kind`, `text`, `why`, `cut`, `seconds`, `language`), once that is done |
| GET | `/api/attachments/:id/audio` | — | read | — | — | Attachment audio bytes |
| GET | `/api/recording` | — | read | — | — | `{ recording }` state |
| POST | `/api/recording` | — | write | — | — | Starts a recording (`title`, optional `lease`). `own` is the call for one that begins by itself, and is checked again. `others` in the answer: solumd puts the sound of the call app under it |
| POST | `/api/recording/audio` | — | write | — | — | Accepts recorded audio for the active recording. With `others`, `behind` says how much sound fits between the end of the piece and now, and `resumed` that a pause was before it; the answer says whose sound is in it |
| POST | `/api/recording/end` | cond. | write | — | — | Ends a recording; `completed: true` (a normal stop, needs `lease`) is honoured only with `X-Solum-Request: 1`, otherwise audio is kept without enrolling a transcript/summary |
| POST | `/api/recording/file` | yes | write | — | — | Makes a meeting of a sound or film that was recorded elsewhere: `pieces` (see `/api/upload/pieces`), `title`, optional `changedAt` in milliseconds and `language`. `{ record }`, with transcript and summary to come as after a recording. 409 in incognito |
| POST | `/api/speech` | yes (managed) | pure | — | #184, #954 | Recognizes a spoken message on this Mac: `language` (or `auto`) and `wavBase64`, a WAV of at most two minutes (16-bit, one channel, 16 kHz). `{ lines, gaps }`, with `auto` also `heard`, the language that it was, or `{ reason }`. One at a time; 409 in incognito. The sound is in a private file of the workspace until the answer, and nowhere else. Draw and ask in the overlay sends these two fields only |
| POST | `/api/speech/language` | yes (managed) | pure | — | #184, #954 | In which languages this Mac would recognize speech by itself: of `language`, which can be `auto`, `{ languages }` or `{ reason }`. Starts the helper without any sound; 409 in incognito. Draw and ask in the overlay sends this one field only |
| GET | `/api/speech/setup` | yes (app) | pure | — | #828 | What a computer without a speech recognition of its own needs for a transcript: `{ setup }` with `ready`, the program whisper.cpp, the models, the free space and a running download. `setup` is `null` in the Mac app. Looks for the program by its files and starts nothing |
| POST | `/api/speech/program` | yes (app) | write | — | #828 | The yes to the whisper.cpp that was found: `path` and `digest` as they were shown (409 otherwise). Starts it for its help. In the audit log and in the list of permissions |
| DELETE | `/api/speech/program` | yes (app) | write | — | #828 | Takes that back. What runs with it ends |
| POST | `/api/speech/models` | yes (app) | write | ⚠ huggingface.co | #828 | Gets one of the two models: `model` and `bytes`, which has to be its exact size (409 otherwise). In the audit log. Not in incognito |
| POST | `/api/speech/models/stop` | yes (app) | write | — | #828 | Stops that. What has come stays, and the next try goes on there |
| DELETE | `/api/speech/models/:id` | yes (app) | write | — | #828 | Deletes a model. 409 while a recording is transcribed |
| GET | `/api/quick-write` | yes | pure | — | #185 | What the window of Quick write needs of the settings at a press: `general`, `appearance`, the excluded apps, private mode, incognito, and whether this Mac recognizes speech |
| POST | `/api/quick-write` | yes | write | ⚠ sent text | #185 | Has the model of the settings write a text from `request`, `selection`, `draft`, `window` and `app`: outbound, recorded in the sent log. No tools, and nothing is stored. Refused while Quick write is off and for an excluded app |
| POST | `/api/quick-write/clean-up` | yes | write | ⚠ sent text | #185 | Has a model set the punctuation of dictated `words`: outbound, recorded in the sent log |
| GET | `/api/quick-write/history` | yes | pure | — | #185 | The last 50 texts that were inserted or copied |
| POST | `/api/quick-write/history` | yes | write | — | #185 | Adds one, unless the list or Quick write is off or Solum is incognito: `{ kept }` |
| DELETE | `/api/quick-write/history` | yes | write | — | #185 | Empties the list |
| POST | `/api/captions/translate` | — | pure | — | — | Translates live caption lines |
| POST | `/api/captions/answer` | — | write | ⚠ sent text | — | Answers a question from meeting captions with the allowed tools: sends captions to a model (outbound, recorded in the sent log) |
| POST | `/api/views` | — | write | — | — | Creates a saved view |
| PATCH | `/api/views/:id` | — | write | — | — | Changes a saved view |
| DELETE | `/api/views/:id` | — | write | — | — | Deletes a saved view |
| GET | `/api/storage` | — | read | — | — | Capture storage audit |
| POST | `/api/storage/clean` | — | write | — | — | Removes old captures per the plan |
| POST | `/api/search` | — | read | — | — | Ranked search over records (with filters); `save: true` also stores the search in history (write). `indexing` in the answer is the number of records that came in just now and are missing |
| POST | `/api/search/session` | yes | read | — | #385 | Creates a local search session (`workspaceKey`, `query`, filters, optional memory) |
| GET | `/api/search/session/:id` | yes | read | — | #385 | Reads the next slice of a local search session (`?workspace=`) |
| POST | `/api/search/session/:id/remember` | yes | write | — | #385 | Remembers a search session's results into history |
| POST | `/api/search/ask` | — | write | ⚠ sent text | — | Answers a question from the records found: sends the found records to the chosen model (outbound, recorded in the sent log). 409 when a stated `announcedDefault` is no longer the default model |
| GET | `/api/searches` | — | read | — | — | Search history |
| DELETE | `/api/searches` | — | write | — | — | Clears search history |
| GET | `/api/searches/:id` | — | read | — | — | Reopens one saved search |
| DELETE | `/api/searches/:id` | — | write | — | — | Deletes one saved search |
| GET | `/api/timeline` | — | read | — | — | Timeline window (`query`) |
| GET | `/api/timeline/overview` | — | read | — | #956 | What the rail of the Timeline shows around a moment (`around`, `span` in milliseconds): the captures where the app changes or a silence begins or ends, without texts and pictures |
| GET | `/api/timeline/lines` | — | read | — | — | Timeline lines (`query`) |
| GET | `/api/timeline/context` | — | read | — | #385, #954 | Timeline context for the assistant, and what Draw and ask needs to listen: `voice` with `language`, `elsewhere`, `privateMode`, `speaksHere`, `sendOnRelease` and `incognito` |
| GET | `/api/timeline/picture/:id` | — | read | — | #385 | Timeline frame image bytes |
| POST | `/api/upload` | — | write | — | — | Keeps a file for a record (`recordId`) or for a message: `name`, `mimeType`, `kind` and `contentBase64`, or `pieces` where it has come in pieces |
| POST | `/api/upload/pieces` | — | write | — | — | Begins a file that is larger than a request can be: `name`, `bytes`. `{ id }`. 507 when it does not fit on the disk, 409 in incognito |
| POST | `/api/upload/pieces/:id` | — | write | — | — | The next piece of it: `offset`, which is the end of the piece before, and `contentBase64`. A file whose next piece does not come within a minute is removed |
| DELETE | `/api/upload/pieces/:id` | — | write | — | — | Removes what has come of it |
| GET | `/api/dashboards` | — | read | — | — | Lists dashboards with evaluated results |
| POST | `/api/dashboards` | — | write | — | — | Creates a dashboard |
| GET | `/api/widgets` | — | read | — | #768 | The widgets of the user's own with what they show. Those in `?hidden=id,id` come without it |
| POST | `/api/widgets/look` | — | read | — | #768 | `{ widget, before? }`: what a description would show, and in what it goes beyond `before`. Saves nothing |
| POST | `/api/widgets` | — | write | — | #770 | `{ widget, id?, wish?, chat? }`: adds one. An unknown part → 400 with every reason; with `chat`, 409 in incognito |
| PUT | `/api/widgets/:id` | — | write | — | #770 | `{ widget, seen, agreed?, wish?, chat? }`: changes one. 409 when it has changed since `seen`, or with `adds` when it shows or does more and `agreed` is missing |
| DELETE | `/api/widgets/:id` | — | write | — | #770 | `{ seen }`: removes one and answers with what it was, for Undo |
| POST | `/api/widgets/check` | — | write | — | #768 | `{ id }`: marks an open task as done, with a receipt for `/api/records/:id/changes/:receipt/undo` |

### 3.3 Screen annotations (#520) (4)

| Method | Path | `X-Solum-Request: 1` | Read-only | Sensitive | Issue | What it does |
| --- | --- | --- | --- | --- | --- | --- |
| POST | `/api/annotations/context` | — | pure | no secrets | #520 · #551 | Reads annotation v1 strictly and returns the bounded, injection-safe assistant context (`context`, `question`, `region`, `needsImage`, `askedByDefault`, `characters`, `provenance: "ocr"`), plus `cropRect`/`fitSize` when `imageSize` (and `maxEdge`) is given. Nothing stored, logged or sent |
| POST | `/api/annotations/image-policy` | — | pure | no secrets | #520 · #561 | Fail-closed decision whether the crop may be sent: `{ allowed, reason, summary?, cropRect?, fitSize? }` using the workspace's own `privacy.homeLocalOnly`/`privateMode`/`privateLocalOnly` and the machine's offline state (never the request body). Never returns OCR text, question, title or picture |
| POST | `/api/annotations/sent` | yes | write | no secrets | #520 · #567 | Records a sent crop in the sent log as its numbers-only summary (`textLength`, `includesImage`, `regionAreaRatio`, `destination`, optional `modelId`/`providerId`); every other field is ignored and never stored. Answers `{ ok: true, id }` |
| POST | `/api/annotations/prepare` | yes | pure | no secrets | #520 · #580 | One integrated turn: `{ context, provenance, imageSend, crop?, sent }` from `prepareAnnotationTurn`; privacy flags and offline state are read on the server, body privacy fields are ignored. Writes nothing (`sent` is handed to `/sent` by the caller) |

### 3.4 Tasks, routing & task runs (14)

| Method | Path | `X-Solum-Request: 1` | Read-only | Sensitive | Issue | What it does |
| --- | --- | --- | --- | --- | --- | --- |
| GET | `/api/tasks/routing/audit` | — | read* | no secrets | #517 · #549 | One page of kept routing decisions, newest first (`limit` 1–200 default 50, `recordId`, `before` cursor → `nextBefore`). Audit rows hold fixed codes, ids and the fixed explanation only — never a task title, body or credential |
| GET | `/api/tasks/routing/summary` | — | read | no secrets | #517 · #579 | Selector counts (`delegate`/`auto`/`local`/`cloud`/`unassigned`/`invalid`), 24h/7d audit counts by resolved target, and the workspace's own routing conditions now (`environment` snapshot; quota headroom `"unknown"` without a fresh signal). Writes nothing, creates no table, no task title/body/path/token |
| GET | `/api/task-runs/for/:id` | yes | read | app only | #517 | What has come of this One DB task: the Task of a chat that works on it, the last run or the last task of an agent |
| GET | `/api/task-runs/for/:id/plan` | yes | read | app only | #517 | Who could do the task now, best first. Starts nothing |
| POST | `/api/task-runs/for/:id/start` | yes | write | app only | #517 | **Do this**: has it done at once by the one that was picked (`{ model }` or `{ agent }`), or by the first of the plan. 409 when that one cannot, or when it is being worked on |
| POST | `/api/tasks/routing/plan` | — | pure / write | no secrets | #517 · #549 | Routes the waiting tasks together under one condition set (`ids`, `environment`, `needs`, optional `record: true`). Without `record` nothing is written; with `record: true` each decision is kept in the audit log (`recorded` count) |
| GET | `/api/tasks/:id/routing` | — | read* | — | #517 · #549 | The task's selector (Auto + `defaulted: true` when none stored) and its current routing decision; any condition/need may be asked in the query as a "what if" (`?offline=true&requiresLocal=true` …). 404 unknown, 400 not a task; private mode still forces `privateOnly`/`localOnly` |
| PUT | `/api/tasks/:id/routing` | — | write | — | #517 · #549 | Sets the selector (`{ target: "delegate", assignee }` / `{ target: "auto" }` / `local` / `cloud`), resolved under current conditions; kept on the record as `desktop_ui` and recorded in `task_routing_audit`. Returns `{ routing, audit }` |
| DELETE | `/api/tasks/:id/routing` | — | write | — | #517 · #549 | Clears the selector (back to Auto) and records that decision in the audit log |
| GET | `/api/task-runs/access` | yes (managed) | read | — | #385 | Which programs could work on a Task, for the switch Full access |
| GET | `/api/task-runs/:id` | yes (managed) | read | — | #385 | Inspects one Task run |
| POST | `/api/task-runs/:id/again` | yes (managed) | write | — | #385 | Asks once more for what has not come back |
| POST | `/api/task-runs/:id/start` | yes (managed) | write | — | #385 | Starts one that waits. 409 when something is in the way |
| POST | `/api/task-runs/:id/cancel` | yes (managed) | write | — | #385 | Cancels a Task run |
| GET | `/api/inbox/tasks/:id` | — | read | — | #385 | One inbox task |
| POST | `/api/inbox/tasks/:id/cancel` | — | write | — | — | Cancels an inbox task |
| POST | `/api/inbox/tasks/:id/again` | — | write | — | — | Lets a task that its agent went silent on be picked up once more |
| DELETE | `/api/inbox/tasks/:id` | — | write | — | — | Forgets an inbox task |

### 3.5 Home, chat, conversations, channels & model providers (28)

| Method | Path | `X-Solum-Request: 1` | Read-only | Sensitive | Issue | What it does |
| --- | --- | --- | --- | --- | --- | --- |
| GET | `/api/home/models` | yes | read | — | #385 | Models offered on Home (starts detection) |
| GET | `/api/home/conversation` | yes | read | — | #385 | The one canonical Home conversation state. All its turns, or with `last` only so many of the newest: the app asks for 50, then for all since the turn `from`, with `more` before it, and `earlier` counts the rest. `active` is the newest question without an answer, and `beside` has the earlier ones that still go on or got none, each like `active` (#906). Its `partial` and `doing` are the answer up to now and what goes on before the next word (#718), `additions` was added to the message, and `files` is there when it got no answer. `next` are the messages that wait, with what for in `waitsFor` (`room`, `here` or `answer`), or are held, with the reason (#717), or wait for a connection (`offline`, #737). A turn with `unfinished` (`stopped` or `interrupted`) has only a part of its answer | `device` is the name of the paired device that asked (#769) |
| PUT | `/api/home/private-mode` | yes | write | — | #292 | Switches private mode on or off for the Home conversation |
| PATCH | `/api/home/draft` | yes | write | — | #385 | Saves the Home draft |
| POST | `/api/home/ask` | yes | write | — | #385 · #717 | Asks Home (the continuous assistant conversation), also beside answers that are being made (#906). It answers at once with 202 and `{ next: { id } }` when there is no room for one more: the message waits as one of `next` and the draft is empty. The same comes when nobody got it and it waits for a connection (#737), and when it was added to a running one |
| PUT | `/api/home/next/:id` | yes | write | — | #717 | Other words for a message that waits (`{ message, expectedRevision }`). 409 when it has gone out or was changed elsewhere |
| DELETE | `/api/home/next/:id` | yes | write | — | #717 | Takes a message that waits back, and answers with it. 409 when it has gone out |
| POST | `/api/home/next/:id/send` | yes | write | — | #717 | Lets a held message go, as everything is set now, or tries one that waits for a connection. 409 when it has gone out |
| POST | `/api/home/calls/:id` | yes | write | — | #385 | Answers a pending Home tool call question |
| DELETE | `/api/home/calls/:id` | yes | write | — | #385 | Drops a pending Home tool call |
| POST | `/api/home/moment` | yes | write | — | #479 · #520 · #954 | Text of one timeline moment as a file for the shared draft; nothing is sent to a model. With `region` (`{ x, y, width, height }`, 0 to 1 of the picture) the text also says where the marked part is, and with `picture` (Base64 of a JPEG, at most 1.5 MB, only together with `region`) that part becomes a second file, `picture` in the answer. With `whole` (Base64 of a JPEG, at most 1.5 MB, only together with `picture`) the whole screen becomes a third file, `whole` in the answer, named `<the text's name> (whole screen).jpg`; it is sent to a model only together with the marked part, under the same consent and privacy decision, and the consent card shows both pictures. The `id` of a picture of `/api/capture/freeze` works the same way, from memory only; its text is waited for for one second at most |
| GET | `/api/home/live` | yes | read | — | #718 | The text of the running answer up to now, as `{ turn, at, partial, doing?, ended }`. Waits up to 20 seconds until `at` is larger than `after` (`?turn=<active id>&after=<n>`); `partial` is always the whole text. A turn that is over answers at once with `ended: true`. It writes nothing and opens nothing |
| POST | `/api/home/cancel` | yes | write | — | #385 · #906 | Cancels the running Home answer with this `id`, and no other. One that got no answer goes into the conversation then, marked as not complete |
| POST | `/api/home/reset` | yes | write | — | #385 | Without a token, counts every chat, imported ones and their files; with it, deletes exactly those |
| POST | `/api/chat` | cond. | write | — | — | Legacy chat endpoint; if the body carries `sessionId` the request needs `X-Solum-Request: 1` (403 otherwise) |
| POST | `/api/chat/calls/:id` | — | write | — | #385 | Legacy chat: answers a pending tool call (refuses legacy Home owners) |
| DELETE | `/api/chat/calls/:id` | — | write | — | #385 | Legacy chat: drops a pending tool call |
| DELETE | `/api/chat/queue/:id` | — | write | — | — | Drops a queued chat request |
| POST | `/api/conversations/:id/hold` | — | write | — | — | Marks a conversation changed and returns its queue |
| POST | `/api/online` | — | pure | — | — | Hint that the app is online (nudges the chat and channel queues and what waits on Home) |
| GET | `/api/conversations` | — | read | — | — | Lists conversations (`q`). `shared` is the id of the one that Home shows |
| GET | `/api/conversations/:id` | — | read | — | — | One conversation |
| PATCH | `/api/conversations/:id` | — | write | — | — | Renames or changes a conversation |
| DELETE | `/api/conversations/:id` | — | write | — | #385 | Deletes a conversation (the first of two registrations — the guard — answers; the duplicate at line 2732 is dead) |
| POST | `/api/models/learn-once` | — | write | — | — | "Use once" for a learn/train terms model — kept in memory for the next request only |
| POST | `/api/channels/together` | — | write | — | #753 | The user says that they are the one person in the connected chats `chats`, also of different messengers: they share the last turns and `records` |
| DELETE | `/api/channels/together/:chat` | — | write | — | #753 | Takes one chat out of those that are together |
| POST | `/api/channels/:id/chats` | — | read | — | — | Lists the chats of a messenger to choose from (e.g. iMessage). With `like`, the ID of a connected chat, over its saved login and without the connected ones |
| POST | `/api/channels/:id` | — | write | — | — | Connects a chat of a messenger, also one more with `like`; `records: true` once the user was told that it reads records |
| PATCH | `/api/channels/:id` | — | write | — | — | Switches all connected chats of a messenger on or off (`enabled`), or whether answers there may come from records (`records`); one of them at a time |
| DELETE | `/api/channels/:id` | — | write | — | — | Disconnects all chats of a messenger |
| PATCH | `/api/channels/:id/chats/:chat` | — | write | — | #753 | The same for one connected chat. `records: true` for one that is together with others needs `with`, the IDs of all of them |
| DELETE | `/api/channels/:id/chats/:chat` | — | write | — | #753 | Disconnects one chat |
| DELETE | `/api/channels/:id/others/:other` | — | write | — | #753 | A no to somebody who has written in a chat that is not connected. Nothing is sent |
| POST | `/api/chats/preview` | — | read | — | — | Previews a ChatGPT/Claude export import |
| POST | `/api/chats/import` | — | write | — | — | Imports chats from an export |

### 3.6 Local models (#231, #476) & new-model suggestions (#527) (21)

| Method | Path | `X-Solum-Request: 1` | Read-only | Sensitive | Issue | What it does |
| --- | --- | --- | --- | --- | --- | --- |
| GET | `/api/local-models` | — | read | — | #231 | The local (Ollama) model list and download jobs; with the matching workspace header it also issues a short-lived `generation` receipt for `POST /api/local-models/remove` and `downloads` |
| GET | `/api/models/local/:id/references` | — | read | — | **#476** · #597 | Safe reference labels and counts for one local model — which chats, schedules and Tasks use it, **without chat or Task text**. 409 for a stale workspace/restore |
| GET | `/api/local-models/downloads` | — | read | — | #231 | Lists download jobs |
| POST | `/api/local-models/downloads` | yes | write | — | #231 | Starts a download (`allowInitialPull: true`, model name, optional `host`; needs the `generation` receipt) |
| POST | `/api/local-models/downloads/:id/go-on` | yes | write | — | #231 | Confirms the size and continues a download |
| POST | `/api/local-models/downloads/:id/stop` | yes | write | — | #231 | Stops a download |
| DELETE | `/api/local-models/downloads/:id` | yes | write | — | #231 | Forgets a finished download |
| POST | `/api/local-models/remove` | yes | write | — | #231, **#476** | Deletes an Ollama model after the exact digest/size confirmation; with #476 it refuses (409) while any chat, schedule, Task or download references it, and requires the guard (`deletionAvailable`) |
| GET | `/api/model-keys` | — | read | no secrets | **#516** | For each model company: whether there is a key, the models that it lists and the chosen ones. Never the key |
| POST | `/api/model-keys` | yes | write | no secrets | **#629** | `{ vendor, name, key, agreed }`: one more key for a company. In the routes below `:vendor` is then its `slot`, such as `openai-api@1a2b3c4d` |
| PUT | `/api/model-keys/:vendor` | yes | write | no secrets | **#516** | `{ key, agreed }`; keeps the key in `Credentials` (`credentials-models`). `agreed` is the version of the words about the bill. Asks nobody |
| DELETE | `/api/model-keys/:vendor` | yes | write | no secrets | **#516** | Removes the key and stops what runs with it |
| POST | `/api/model-keys/:vendor/check` | yes | write | no secrets | **#516** | Reads the list of models with the key. No model is asked |
| PUT | `/api/model-keys/:vendor/models` | yes | write | no secrets | **#516** | `{ models }`: which of them Solum may ask |
| GET | `/api/models/suggestions` | — | read (records) | — | **#527** · #536 | Runs the free-metadata check (CLI presence, OpenCode list, the model file of Codex, the help of Claude Code, Ollama tags, the stored list of each API key — no model request) and returns new-model suggestions with `comparison` against the current default and `changedFields`. **Records the snapshot in `model-updates.json` when the workspace key header is sent** (`stored: true`); without it nothing is stored. With `X-Solum-Request: 1` it first asks the companies of the user's API keys for their lists (not in Incognito, not while only this computer may be used); `unanswered` names those that did not answer |
| GET | `/api/models/suggestions/summary` | — | read | — | **#527** · #569 | Same check but **never records** it: counts by provider, `requiresConsent`, `mutedProviders`, `baseline`, `checkedAt` — safe for a polling badge |
| GET | `/api/models/suggestions/state` | — | read | — | **#527** · #584 | Stored decisions: ignored / dismissed / snoozed (with `expired`) and muted providers; reads the file only |
| POST | `/api/models/suggestions/use` | **yes** | write | — | **#527** | Puts the model where the body says: `{ provider, modelId, fingerprint, from, to, places }`, as the app has shown it. 409 when the model is not listed so any more or something else stands in these places; changes the default model or these roles and nothing else; audited; returns `settings` |
| POST | `/api/models/suggestions/try` | **yes** | write | — | **#527** | "Try in this chat" for `{ provider, modelId, fingerprint }`: 409 when it is not listed so any more; makes a model of an API key one that Solum may ask; audited; returns `modelId`, which the app puts into the draft of Home. No setting changes and the suggestion stays |
| POST | `/api/models/suggestions/ignore` | — | write | — | **#527** · #536 | Never ask about `{ provider, modelId, fingerprint }` again (needs workspace key, 409 on mismatch) |
| POST | `/api/models/suggestions/dismiss` | — | write | — | **#527** · #536 | Stays quiet for that version/fingerprint |
| POST | `/api/models/suggestions/dismiss-all` | — | write | — | **#527** · #569 | Dismisses the named `suggestions` list (1–200) in one atomic write |
| POST | `/api/models/suggestions/snooze` | — | write | — | **#527** · #536 | Asks again later (→ `until`, default 7 days) |
| POST | `/api/models/suggestions/clear` | — | write | — | **#527** · #536 | Clears ignore/dismiss/snooze for `{ provider, modelId }` |
| POST | `/api/models/suggestions/unignore` | **yes** | write | — | **#527** · #584 | "Show again" for `{ provider, modelId }`: clears the decision and drops the seen record; audited when a decision existed (`reopened: false` no-ops without audit). A muted provider stays muted |
| POST | `/api/models/providers/:id/mute` | — | write | — | **#527** · #536 | Mutes a provider's suggestions |
| DELETE | `/api/models/providers/:id/mute` | — | write | — | **#527** · #536 | Unmutes a provider |

### 3.7 Memory & Memory Forest (26)

| Method | Path | `X-Solum-Request: 1` | Read-only | Sensitive | Issue | What it does |
| --- | --- | --- | --- | --- | --- | --- |
| GET | `/api/memory/status` | — | read | — | — | Memory adapters' status, active kind, proposals, vectors |
| GET | `/api/memory/search` | yes | read | — | — | Searches the active memory. With `words=true` only by the words that the pages have, without the model that compares by meaning |
| GET | `/api/memory/read` | yes | read | — | — | Reads a memory page |
| GET | `/api/memory/timeline` | yes | read | — | — | Memory timeline |
| GET | `/api/memory/recent` | yes | read | — | — | Recent memory changes |
| GET | `/api/memory/plugins` | — | read | — | — | Lists memory plugins, and in `included` those that come with Solum |
| POST | `/api/memory/plugins` | yes | write | — | — | Adds a memory plugin (loads its code) |
| DELETE | `/api/memory/plugins/:id` | — | write | — | — | Removes a memory plugin |
| POST | `/api/memory/switch` | — | write | — | — | Switches the active memory kind |
| POST | `/api/memory/connect` | — | write | — | — | Connects a memory folder |
| POST | `/api/memory/migrate` | — | write | — | — | Migrates memory between kinds |
| POST | `/api/memory/propose` | — | write | — | — | Proposes a memory change |
| POST | `/api/memory/commit` | — | write | — | — | Commits a pending memory proposal |
| POST | `/api/memory/reject` | — | write | — | — | Rejects a pending memory proposal |
| GET | `/api/memory/pages` | yes | read | — | — | Memory page outline (`?instance=…`). With `soon=true` it does not wait for the titles: `reading` says how many pages go by their file names, and asking again gives more. Each page has its `first` sentence and when it was changed. `upkept` is one that Solum keeps by itself, and `starter` the greeting of a new memory |
| GET | `/api/memory/page` | yes | read | — | — | Reads one memory page (`instance`, `path`) |
| POST | `/api/memory/page` | — | write | — | — | Saves what the user wrote, at once and in every layer. 409 with the page as it is now when that is not the one that was `seen`. Without `path`, a new page gets its place by its heading and, in a Memory Forest, by `layer` |
| GET | `/api/memory/versions` | yes | read | — | #744 | What happened to a page, newest first (`instance`, `path`, `limit`) |
| GET | `/api/memory/versions/one` | yes | read | — | #744 | One change: the text before it, what was different, and the page now (`revision`) |
| POST | `/api/memory/versions/put-back` | — | write | — | #744 | Gives a page the text from before a change. 409 with the page as it is now when that has changed and `seen` does not fit |
| GET | `/api/memory/versions/forget` | yes | read | — | #744 | What removing earlier versions for good would take, of one page or all, with a `digest` |
| POST | `/api/memory/versions/forget` | — | write | — | #744 | Removes exactly that for good, 409 otherwise |
| GET | `/api/memory/pages/deleted` | yes | read | — | #744 | Deleted pages of the memory in use |
| POST | `/api/memory/pages/delete` | — | write | — | #744 | Moves a page to the trash of its memory, when it is still the one that was `seen` |
| GET | `/api/forest` | yes | read | — | — | Memory Forest status |
| POST | `/api/forest/preview` | yes | read | — | — | Previews setting up a Memory Forest |
| POST | `/api/forest/setup` | yes | write | — | — | Sets up the Memory Forest |
| GET | `/api/forest/passes` | — | read | — | — | The keeper's pass offer |
| POST | `/api/forest/keeper/preview` | yes | read | — | — | Previews a keeper pass |
| POST | `/api/forest/keeper` | yes | write | — | — | Runs a keeper pass |
| POST | `/api/forest/doctor` | yes | read | — | — | Forest doctor report |
| POST | `/api/forest/bring` | yes | write | — | — | Brings chats to the forest |
| DELETE | `/api/forest` | yes | write | — | — | Leaves the Memory Forest |

### 3.8 Memory Forest grants & proposal queue (#524) (13)

| Method | Path | `X-Solum-Request: 1` | Read-only | Sensitive | Issue | What it does |
| --- | --- | --- | --- | --- | --- | --- |
| GET | `/api/forest-grants` | — | read | no secrets | **#524** · #533 | Every per-agent read grant in whatever state, and every one-time prompt, newest first. `onThisComputer` marks an agent known by its key (#823). `viaInbox` marks an agent known by its inbox token. Scope words only (folders/tags), no page content. Creates no table |
| PUT | `/api/forest-grants/:agentId` | **yes**¹ | write | no secrets | **#524** · #533 | The user's explicit yes for one agent: `{ scope: { kind: "all" \| "folders" \| "tags" \| "layers", … }, mode?, expiresAt?, agentName? }`; enabled at once (read-only by default), replaces an earlier grant. Audited |
| POST | `/api/forest-grants/revoke-all` | **yes**¹ | write | no secrets | **#524** · #533 | Revokes every grant not yet revoked; returns `revoked` count |
| POST | `/api/forest-grants/:agentId/disable` | **yes**¹ | write | no secrets | **#524** · #533 | Switches an existing grant off at once (keeps its scope) |
| POST | `/api/forest-grants/:agentId/enable` | **yes**¹ | write | no secrets | **#524** · #533 | Switches an existing grant back on; 409 if revoked, expired, or changed since `seen` |
| GET | `/api/forest-grants/choices` | — | read | no secrets | **#524** | Folders, tags and layers of the memory in use, for the form of a permission |
| POST | `/api/forest-grants/:agentId/revoke` | **yes**¹ | write | no secrets | **#524** · #533 | Revokes for good; `revoked: false` when already revoked |
| POST | `/api/forest-grants/:agentId/decline` | **yes**¹ | write | no secrets | **#524** · #533 | User says no: stays closed (any grant revoked), agent is not asked again until reopened |
| POST | `/api/forest-grants/:agentId/reopen` | **yes**¹ | write | no secrets | **#524** · #533 | Lets the one-time prompt be shown again after a decline (`reopened: false` if none) |
| GET | `/api/forest-proposals` | — | read* (sync) | — | **#524** · #564 | Proposal queue, newest first (`status`, `limit` 1–200 default 50, `before` cursor). May UPDATE pending rows to mirror a decision already made in the Memory Forest; waiting rows whose page changed carry `stale: true`. Returns proposal `content` and `path` (the approval screen needs them) |
| GET | `/api/forest-proposals/summary` | — | read* (sync) | no secrets | **#524** · #566 | Counts for a badge (`pending`, `approved`, `rejected`, `lastDecidedAt`, optional `stale`) — never a path, text or secret |
| POST | `/api/forest-proposals/prune` | **yes** | write | no secrets | **#524** · #566 | Deletes old decided rows only (`olderThanDays` default 90 clamped 1–36,500, `maxRows` default 10,000 clamped 100–1,000,000); a waiting proposal is never deleted; `delete_record` gate, audited with bounds only |
| POST | `/api/forest-proposals/:id/approve` | yes | write | — | **#524** · #564 | The user's yes: the body carries `reviewedDigest` (SHA-256 hex of the exact reviewed change — `forestProposalReviewDigest`; missing/malformed is 400); the Memory Forest is read at the commit boundary — queued row vs pending adapter proposal mismatch (409 `queue mismatch`), digest mismatch (409 `review mismatch`), stale (409) / already decided (409) / no longer pending (409); claim `pending → approved`, the agent's grant is re-checked as the last authorization boundary (active, `propose`, page in scope → 403, claim put back); the adapter verifies the same digest again inside its commit lock (`MarkdownAdapter.commitWrite(..., review)`) before gate/page write and commits to the Memory Forest (409 + claim put back + no success audit on mismatch); returns `{ proposal, revisionId }`. The `memory_commit_upper` audit entry is written only on success. If the commit fails the claim is put back |
| POST | `/api/forest-proposals/:id/reject` | yes | write | — | **#524** · #564 | The user's no: `pending → rejected` atomically, the Memory Forest forgets the proposal; 404 unknown, 409 already decided |

¹ In the packaged app also the credential of the start and the exact `X-Solum-Workspace` (403 without them, 409 for another
workspace), checked in `forestGrants.ts`. The notice of an ask and the card in Security use these routes.

### 3.8a Agents on this computer (#823) (5)

| Method | Route | Asked | Effect | Secrets | Issue | What |
| --- | --- | --- | --- | --- | --- | --- |
| GET | `/api/local-agents` | — | read | no secrets | **#823** | Claude Code and Codex with the state of their entry, and the other agents that are let in. Reads the settings of the programs, starts nothing |
| POST | `/api/local-agents` | **yes**¹ | write | no secrets | **#823** | Lets in an agent by `name`; the answer has the command to copy and never the key |
| DELETE | `/api/local-agents/:id` | — | write | no secrets | **#823** | Takes one back, with its Memory Forest permission |
| POST | `/api/local-agents/entries/preview` | **yes** | read | no secrets | **#823** | `{ action: "add" \| "remove", cli: "claude" \| "codex" }`: the exact commands, the file and a `digest` |
| POST | `/api/local-agents/entries/apply` | **yes**¹ | starts the program | no secrets | **#823** | Runs what was shown; 409 when it is not that any more. `remove` takes the agent back in any case |

### 3.9 Calendars, Apple Notes, Apple Contacts, Apple Mail, Location, MCP servers, extensions & skills (30, and 8 of #491, 7 of #490, 9 of #489 and 2 for Home that came after the count above)

| Method | Path | `X-Solum-Request: 1` | Read-only | Sensitive | Issue | What it does |
| --- | --- | --- | --- | --- | --- | --- |
| GET | `/api/calendars` | — | read | — | — | Lists calendar accounts (CalDAV / .ics), with their calendars and task lists |
| POST | `/api/calendars` | yes | write | — | — | Adds a calendar account. `{ kind: "google", accountId }` takes one that is signed in under Google Workspace |
| PATCH | `/api/calendars/:id` | yes | write | — | — | Changes one thing of a calendar account: `enabled`, `address`, `password`, or a `calendar` or a `taskList` with one of `chosen`, `tells` (whether Solum tells when what is in it is due), `writes`, `takesNew`, `missing` (`trash`/`keep`), or `event` or `task` and `there` (`delete`/`keep`) |
| DELETE | `/api/calendars/:id` | yes | write | — | — | Removes a calendar account |
| POST | `/api/calendars/:id/look` | yes | read | — | — | Looks at a calendar (fetches events) |
| GET | `/api/records/:id/calendar` | — | read | — | #143 | What to know before an event of a calendar is changed: whether it repeats, how many guests it has, and the last change |
| POST | `/api/records/:id/calendar` | yes | write | — | #143 | Changes or deletes an event that repeats or has guests, here and in its calendar: `op`, `scope` (`one`, `following`, `all`), `changes`, `seen`, and `guests` for one with guests |
| POST | `/api/records/:id/calendar/guests` | yes | read | — | #143 | Asks the calendar server who the guests are now. Its `digest` goes back with the yes |
| POST | `/api/calendar-changes/:id/guests` | yes | read | — | #143 | The same before such a change is taken back |
| POST | `/api/calendar-changes/:id/undo` | yes | write | — | #143 | Takes such a change back, here and in its calendar |
| POST | `/api/calendars/:id/sync` | yes | write | — | — | Syncs a calendar account: its calendars and task lists, both ways where the user has allowed it |
| GET | `/api/apple-notes` | — | read | — | #491 | What Solum knows of the connection: state, when, chosen folders. Never asks Notes |
| DELETE | `/api/apple-notes` | yes | write | — | #491 | Ends what is being read and forgets the chosen folders |
| POST | `/api/apple-notes/folders` | yes | starts | folder names | #491 | Asks Notes for its folders; the first time, macOS asks the user. 502 with a text when it refuses or does not answer |
| PUT | `/api/apple-notes/folders` | yes | write | — | #491 | Chooses folders by the ids of the last answer (`folders`) |
| POST | `/api/apple-notes/search` | yes | starts | note titles | #491 | Newest notes in the chosen folders, or those with the words of `query` |
| POST | `/api/apple-notes/preview` | yes | starts | note text | #491 | What copying `notes` (1–50 ids, `conflicts` `skip` or `copy`) would do; writes nothing |
| POST | `/api/apple-notes/copy` | yes | write | — | #491 | Does what the preview with `receipt` showed, or 409. `made` has the ids of the new records |
| POST | `/api/apple-notes/stop` | yes | — | — | #491 | Ends what is being read |
| GET | `/api/apple-contacts` | — | read | — | #490 | What Solum knows of the connection: `state`, when, `on`. Never asks Contacts |
| DELETE | `/api/apple-contacts` | yes | write | — | #490 | Ends a lookup and switches the connection off |
| POST | `/api/apple-contacts/connect` | yes | starts | — | #490 | Asks Contacts only how many people it has (`all`); the first time, macOS asks the user. 502 with a text when it refuses or does not answer |
| POST | `/api/apple-contacts/search` | yes | starts | names, addresses, numbers | #490 | At most 20 people with `query` (2 characters or more) in the name or the organization. Stored and logged nowhere |
| POST | `/api/apple-contacts/stop` | yes | — | — | #490 | Ends a lookup |
| GET | `/api/apple-mail` | — | read | — | #489 | What Solum knows of the connection: `state`, when, `on`, chosen mailboxes. Never asks Mail |
| DELETE | `/api/apple-mail` | yes | write | — | #489 | Ends what is being asked and forgets the chosen mailboxes |
| POST | `/api/apple-mail/mailboxes` | yes | starts | mailbox names | #489 | Asks Mail for its accounts and mailboxes; the first time, macOS asks the user. 502 with a text when it refuses or does not answer |
| PUT | `/api/apple-mail/mailboxes` | yes | write | — | #489 | Chooses mailboxes by the ids of the last answer (`mailboxes`) |
| POST | `/api/apple-mail/search` | yes | starts | senders, subjects | #489 | At most 20 mails of the chosen mailboxes, the newest or those with the words of `query`, and how many were not looked at. Stored and logged nowhere |
| POST | `/api/apple-mail/open` | yes | starts | mail text | #489 | The text of one mail (`id`) that the last search has shown, and the names of its attachments. Stored and logged nowhere |
| POST | `/api/apple-mail/draft` | yes | starts | addresses, text | #489 | Opens a draft in Mail with `to` (1–20, one address each), `subject` and `text`, and says whether Mail has exactly that. Sends nothing |
| POST | `/api/apple-mail/reply` | yes | starts | addresses | #489 | Has Mail open its own reply to one mail (`id`) that the last search has shown, and says who gets it (`to`, `copies`). Takes no text and sends nothing |
| POST | `/api/apple-mail/stop` | yes | — | — | #489 | Ends what is being asked |
| GET | `/api/apple-home` | — | read | — | #489, #490, #491 | In which of `apple-mail`, `apple-notes`, `apple-contacts` Home may look (`looks`) |
| PUT | `/api/apple-home` | yes | write | — | #489, #490, #491 | Lets Home look in one of them (`look`, `on`), or takes that back. 409 while it is not connected |
| GET | `/api/apple-location` | — | read | — | #490 | Whether a model in Home may ask where this Mac is: `supported`, `on`, `exact`. Never a position, and never asks macOS |
| PUT | `/api/apple-location` | yes | write | — | #490 | Switches that on or off (`on`, `exact`). Off, it also forgets `exact` |
| GET | `/api/mcp/servers` | — | read | no secrets | — | Lists MCP servers (secrets as **names** only) and current grants |
| POST | `/api/mcp/servers` | yes | write | — | — | Adds an MCP server (starts/asks it once) |
| POST | `/api/mcp/servers/:id/refresh` | yes | write | — | — | Refreshes an MCP server's tools |
| PATCH | `/api/mcp/servers/:id` | — | write | — | — | Changes an MCP server or its tool modes |
| DELETE | `/api/mcp/servers/:id` | yes | write | — | — | Removes an MCP server |
| POST | `/api/mcp/servers/:id/sign-in` | yes | write | — | — | Starts/answers OAuth sign-in for a remote MCP server |
| DELETE | `/api/mcp/servers/:id/sign-in` | — | write | — | — | Cancels an MCP sign-in |
| DELETE | `/api/mcp/servers/:id/account` | yes | write | — | — | Signs out of an MCP server |
| GET | `/api/extensions` | — | read | — | — | Extension state (MCP servers per CLI) |
| PATCH | `/api/extensions` | — | write | — | — | Chooses CLIs |
| GET | `/api/extensions/search` | yes | read | — | — | Searches for MCP servers |
| POST | `/api/extensions/resolve` | yes | read | — | — | Resolves an extension request |
| POST | `/api/extensions/preview` | yes | read | — | — | Previews installing an extension |
| POST | `/api/extensions/apply` | yes | write | — | — | Applies an extension install |
| POST | `/api/extensions/take` | yes | write | — | — | Takes back an extension |
| DELETE | `/api/extensions/:id/places/:target` | — | write | — | — | Releases an extension from one target |
| GET | `/api/skills` | — | read | — | — | Skills state (per CLI) |
| POST | `/api/skills/find` | yes | read | — | — | Finds skills |
| POST | `/api/skills/look` | yes | read | — | — | Looks at a skill |
| POST | `/api/skills/preview` | yes | read | — | — | Previews a skill install |
| POST | `/api/skills/apply` | yes | write | — | — | Applies a skill install |
| POST | `/api/skills/take` | yes | write | — | — | Takes back a skill |
| POST | `/api/skills/:id/check` | yes | read | — | — | Checks a skill |
| DELETE | `/api/skills/:id/places/:folder` | — | write | — | — | Releases a skill from one folder |

### 3.10 App plugins, devices & agent inbox (34)

What a paired device itself calls is not here. Those routes (`/v1/…`) are on a port of their own, in `packages/daemon/src/deviceServer.ts`: see
[devices.md](devices.md#protocol).

| Method | Path | `X-Solum-Request: 1` | Read-only | Sensitive | Issue | What it does |
| --- | --- | --- | --- | --- | --- | --- |
| GET | `/api/app-plugins` | — | read | — | — | Lists app plugins, and in `included` those that come with Solum and are not added |
| POST | `/api/app-plugins/preview` | — | read | — | — | Previews a plugin folder, with what Node.js does not keep it from (`gaps`) and the `look` that a yes needs |
| POST | `/api/app-plugins` | yes | write | — | — | Adds an app plugin: `dir`, `digest` and `look` of the preview, once. Needs the current `X-Solum-Workspace` |
| PATCH | `/api/app-plugins/:id` | yes | write | — | — | Enables an app plugin, or changes a permission, such as `jobs.run` for its scheduled jobs. Allowing more needs the current `X-Solum-Workspace` |
| DELETE | `/api/app-plugins/:id` | — | write | — | — | Removes an app plugin |
| POST | `/api/app-plugins/:id/commands/:command` | yes | write | — | — | Runs a plugin command |
| POST | `/api/app-plugins/:id/panels/:panel` | yes | write | — | — | Calls a plugin panel |
| POST | `/api/app-plugins/:id/importers/:importer` | yes | read | — | #194 | Gives a file to an importer and shows what it would add. Needs the current `X-Solum-Workspace`, like the next five |
| POST | `/api/app-plugins/:id/import` | yes | write | — | #194 | Writes what the preview with this `receipt` has shown |
| POST | `/api/app-plugins/:id/import/undo` | yes | write | — | #194 | Moves the records of the last import to the trash, but none that was changed or used since |
| POST | `/api/app-plugins/:id/exporters/:exporter` | yes | read | — | #194 | Gives the records in `ids` to an exporter, without what is excluded, and answers with its file |
| POST | `/api/app-plugins/:id/connectors/:connector/search` | yes | read | — | #194 | Asks a connector. The words leave this computer |
| POST | `/api/app-plugins/:id/connectors/:connector/read` | yes | read | — | #194 | The text of one that was found |
| PUT | `/api/app-plugins/:id/connectors/:connector/home` | yes | write | — | #194 | Lets Home ask a connector (`on`), or takes that back. Allowing it needs the current `X-Solum-Workspace` |
| GET | `/api/devices` | — | read | — | — | Paired devices with the rights of each (`note`, `today`, `done`, `ahead`, `files`, `chat`, `records`, `change`) and since when, which records each may read (`reads`: `kinds`, and `tags` or null), waiting requests, `wishes` for more rights, door state with the questions a day (`questions`, `asked`) and whether the computer is kept awake (`awake`, `keepsAwake`), code expiry. `door.home` is the way in from the network at home (#774), missing while it is off: `open`, `at`, the `networks` of now with `sure` and `yes`, and `problem` |
| PATCH | `/api/devices` | — | write | — | — | Changes the device door (`enabled`, `port`, `address`), how many `questions` devices can ask in 24 hours, and `awake` |
| GET | `/api/devices/home` | yes | read | — | #774 | The home networks in which this computer is now: `id`, `subnet`, `router`, `address`, whether its router can be told from others (`sure`), and whether it has a yes. Starts small programs of the system on macOS and Windows, and opens nothing |
| POST | `/api/devices/home` | — | write | — | #774 | A yes to exactly this `network` (its `id`): devices can come in from there. 400 when the computer is not in it any more |
| DELETE | `/api/devices/home` | — | write | — | #774 | Closes that way at once and ends the yes for every network |
| POST | `/api/devices/code` | — | write | ⚠ token | — | Creates a pairing code: returns `code` for the screen to show once |
| POST | `/api/devices/waiting/:id` | — | write | — | — | Lets a waiting device in, with the rights in `may`, or all that it asked for |
| DELETE | `/api/devices/waiting/:id` | — | write | — | — | Refuses a waiting device |
| POST | `/api/devices/wishes/:id` | — | write | — | — | Allows a paired device what this one question is about, or a part of it (`may`) |
| DELETE | `/api/devices/wishes/:id` | — | write | — | — | Refuses that |
| PATCH | `/api/devices/:id` | — | write | — | — | One right of a paired device: `right` and `allowed`. Allows only what it has asked for once. Or which records it may read: `reads` with `kinds` and `tags` (null for whatever its tags are) |
| DELETE | `/api/devices/:id` | — | write | — | — | Ends a paired device |
| GET | `/api/inbox` | — | read | no secrets | — | Inbox door state and agents (each with `token: "active" \| "expired" \| "revoked" \| "restored"`, never the token value; `tokenEndsAt`, `tokenDays`, `icon`; files of an answer only by name, type and size; `lastSeenAt`, `lastClaimAt` and `lastDoneAt` with the token of now; `hello` is untrusted text of the agent) |
| PATCH | `/api/inbox` | — | write | — | — | Changes the inbox door |
| GET | `/api/inbox/tunnels` | yes | read | — | — | Checks inbox tunnels |
| POST | `/api/inbox/agents` | — | write | ⚠ token | — | Adds an inbox agent (`days` 0, 30, 90 or 365 until the token ends, `icon`): returns `token` **once** (the only answer that carries it) |
| PATCH | `/api/inbox/agents/:id` | — | write | — | — | Changes the user's own note on an agent (`note`) or its `icon` (one of Solum's own or a small picture as a data address), empty takes it away; no agent gets it |
| POST | `/api/inbox/agents/:id/token` | — | write | ⚠ token | — | Issues a new token for an agent (`token` returned once), good for `days` or as long as the one before was made for |
| POST | `/api/inbox/files/:id/save` | — | write | — | #487 | Makes a record in One DB of a file that an agent sent with an answer: `record`. The same press again gives the same record. Refused in incognito |
| POST | `/api/inbox/agents/:id/revoke` | — | write | — | #521 · #548 | Revokes the agent's token **and every connection grant it held** (#521) |
| DELETE | `/api/inbox/agents/:id` | — | write | — | #521 · #548 | Removes the agent and revokes its connection grants (#521) |
| GET | `/api/inbox/agents/:id/tasks` | — | read | — | — | Lists an agent's inbox tasks (`before`) |
| POST | `/api/inbox/agents/:id/tasks` | — | write | — | — | Gives an agent a task |

### 3.11 Connectors, Google Workspace & connection grants (#521) (19)

| Method | Path | `X-Solum-Request: 1` | Read-only | Sensitive | Issue | What it does |
| --- | --- | --- | --- | --- | --- | --- |
| GET | `/api/connectors` | — | read* | ⚠ account | **#521** · #548 | Connector catalog with every service's state, granted scopes and enabled capabilities, the saved Google OAuth client (`configured`; `clientId` and `hasClientSecret` only once something has needed the client since Solum started — never the secret) and the account row. **The account row carries the Google address in `account.account`** — for a masked label use `/api/connectors/google/status` |
| PUT | `/api/connectors/google/client` | — | write | no secrets | **#521** · #548 | Saves the user's own Google OAuth Desktop client `{ clientId, clientSecret? }` in `Credentials` (keychain); a different client disconnects the old one first. Returns `client` + catalog; never the secret |
| POST | `/api/connectors/google/connect` | — | write | no secrets | **#521** · #548 | Starts connecting a service (or one more capability): `{ serviceId, capabilities? }` (default `["read"]`); answers `signIn` (consent URL to open) + catalog. 409 until a client is saved |
| POST | `/api/connectors/google/disconnect` | — | write | no secrets | **#521** · #548 | Disconnects the Google account: deletes tokens here first, asks Google to revoke; `{ revoked, … }` |
| POST | `/api/connectors/google/services/:serviceId/capabilities` | — | write | no secrets | **#521** · #548 | Turns one capability of a service on or off (`{ capability, enabled }`); on needs a connected service (409) and a built capability (400) |
| POST | `/api/connectors/google/accounts/:accountId/services/:serviceId/home` | **managed owner** | write | masked | #521, #629 | Lets Home look in `gmail`, `calendar` or `drive` of one account (`on`), or takes that back. 409 while its reading is not connected and on. Answers with the account, where each of these services has `home` |
| GET | `/api/connectors/google/accounts/:accountId/drive/picked` | **managed owner** | read* | file names | **#521** | All picked Drive files of one account, `{ files, count, max, pick? }`; `pick` says in fixed words and counts where the last pick stands |
| POST | `/api/connectors/google/accounts/:accountId/drive/pick` | **managed owner** | write | no secrets | **#521** | Starts a pick in Google's own picker in the browser: `{ accountId, address, until }`. 409 while Drive of this account is not connected. What comes back is looked up with this account before it is kept |
| DELETE | `/api/connectors/google/accounts/:accountId/drive/picked/:fileId` | **managed owner** | write | file names | **#521** | Forgets one picked file of this account (`removed: false` if not kept) |
| GET | `/api/connectors/google/status` | — | read* | **masked** | **#521** · #600 | Read-only Google summary: `{ connected, accountLabel, services[], picker }`. `accountLabel` is masked (`o***@example.com`); `services` gives `{ id, available, state, scopesCount, grantedRead, hasAdvancedDriveReadonly? }` for the catalog in order (10 built + Chat listed with `available: []`); `picker` = `{ configured, appId, pickedCount }`. **Never** a token, refresh token, client secret, Picker API key, full address, or a picked file's name/id/body. No header, no audit, Google never called |
| GET | `/api/connectors/google/drive/picked` | — | read* | — | **#521** · #574 | Picked Drive files, newest first (`limit` 1–200 default 50), `{ files, count, max }` |
| POST | `/api/connectors/google/drive/picked` | **yes** | write | — | **#521** · #574 | Records one Picker pick `{ fileId, name?, mimeType? }`; idempotent (`created: false`), 409 beyond 200 files; only those three fields are read |
| DELETE | `/api/connectors/google/drive/picked/:fileId` | **yes** | write | — | **#521** · #574 | Forgets one picked file (`removed: false` if not kept) |
| DELETE | `/api/connectors/google/drive/picked` | **yes** | write | — | **#521** · #574 | Forgets every picked file (`cleared` count) |
| GET | `/api/connectors/google/drive/picker-config` | — | read | no secrets | **#521** · #587 | `{ configured, appId }` — never the API key |
| PUT | `/api/connectors/google/drive/picker-config` | **yes** | write | no secrets | **#521** · #587 | Saves `{ appId?, apiKey? }` (omitted value keeps what is stored); the API key goes to `Credentials`, never into the answer/audit/settings/DB |
| DELETE | `/api/connectors/google/drive/picker-config` | **yes** | write | no secrets | **#521** · #587 | Removes the stored app ID and API key; `{ configured: false, appId: null }` |
| GET | `/api/connection-grants` | — | read* | ⚠ account | **#521** · #544 | Every connection grant in whatever state, newest first; an agent only ever sees a masked account through `connections_list`, the owner list carries `account` |
| POST | `/api/connection-grants` | yes | write | — | **#521** · #544 | The user's explicit yes for one agent on one service: `{ agentId, connectorId, serviceId, capabilities, scopes?, agentName?, expiresAt? \| ttlMs? }` (default 24h, max 7 days); replaces the agent's earlier grant for that service. Returns `{ grant, grants }` |
| POST | `/api/connection-grants/revoke-all` | yes | write | — | **#521** · #544 | Revokes every grant not yet revoked |
| POST | `/api/connection-grants/:id/disable` | yes | write | — | **#521** · #544 | Switches a grant off at once |
| POST | `/api/connection-grants/:id/enable` | yes | write | — | **#521** · #544 | Switches a grant back on; 409 if revoked/expired/other workspace |
| POST | `/api/connection-grants/:id/revoke` | yes | write | — | **#521** · #544 | Revokes a grant for good |

### 3.12 CLI permission presets (#525) (9)

| Method | Path | `X-Solum-Request: 1` | Read-only | Sensitive | Issue | What it does |
| --- | --- | --- | --- | --- | --- | --- |
| GET | `/api/cli-permissions` | — | read* | no secrets | **#525** · #547 | Every CLI's preset (`manual`/`auto`/`bypass`), Bypass consent state (`missing`/`active`/`revoked`/invalidation reason), `termsVersion`, `bypassSupported`, plus the audit summary (`total`, 5 newest) |
| GET | `/api/cli-permissions/audit` | — | read* | no secrets | **#525** · #547 | One page of Bypass audit rows, newest first (`limit` 1–500 default 50, `cli`, `before` cursor → `nextBefore`). Whitelisted audit record only; key-shaped text in `cwd`/arguments stays masked |
| POST | `/api/cli-permissions/audit/prune` | **yes** | write | no secrets | **#525** · #576 | Deletes old/beyond-history Bypass audit rows only (`olderThanDays` default 90, `maxRows` default 10,000 kept); `delete_record` gate, audited with bounds only; returns the count |
| GET | `/api/cli-permissions/probes` | — | read | no secrets | **#525** · #606 | Probe history, newest first (`limit` 1–500 default 50, `cli`). Reads the table directly — **no store, no schema, no CLI started**. Each entry: CLI, version, capability fingerprint, time (raw stdout/stderr/environment are never stored) |
| POST | `/api/cli-permissions/probes/prune` | **yes** | write | no secrets | **#525** · #606 | Deletes old/beyond-history probe rows only, always keeping each CLI's newest row (the snapshot the next re-probe compares against) |
| POST | `/api/cli-permissions/probe` | yes | starts | no secrets | **#525** · #562 | Re-probes installed CLI(s) (`{ agentId }` or all) with `--version`/`--help`; a changed version/capability set invalidates Auto/Bypass → Manual; a missing/failed CLI answers 200 with `status: "missing" \| "probe_failed"`. `offers` says for each CLI what can be chosen (`auto`, `bypass`) and why not. Never returns raw output, stderr, environment or tokens |
| PUT | `/api/cli-permissions/:cli/preset` | `auto`: yes | write, `auto` starts | — | **#525** · #547 | Sets `{ preset: "manual" \| "auto" }`; `auto` needs the managed owner request (403) and probes the installed CLI again (400 when its help does not list what Auto needs, 409 when the choice changed meanwhile); `"bypass"` is refused here with 400 (use accept-bypass); choosing another preset revokes a stored Bypass consent |
| POST | `/api/cli-permissions/:cli/accept-bypass` | yes | starts, write | — | **#525** · #547 | Needs the managed owner request (403) and probes the installed CLI again (409 when it is not the version of the yes). Records the warning dialog's explicit consent: `{ affirmative: true, termsVersion, cliVersion, capabilityFingerprint }`; fingerprint must equal the Bypass plan of that CLI version, terms must be current (400 otherwise, nothing changes); on success Bypass is selected |
| POST | `/api/cli-permissions/:cli/revoke-bypass` | — | write | — | **#525** · #547 | Revokes the CLI's Bypass consent and puts it back on Manual at once |

### 3.13 Workspace layouts (#518, #519) (10)

| Method | Path | `X-Solum-Request: 1` | Read-only | Sensitive | Issue | What it does |
| --- | --- | --- | --- | --- | --- | --- |
| GET | `/api/layouts/sidebar` | — | read* | — | **#518, #519** · #555 | Stored sidebar layout (safely restored), with `usedDefault`, `repaired`, `ignored`, `updatedAt` |
| PUT | `/api/layouts/sidebar` | — | write | — | **#518, #519** · #555 | Saves the sidebar layout (body is the layout). Strict validation: wrong shape/version or a missing protected page (Home, Connections, Security) → 400, nothing saved |
| DELETE | `/api/layouts/sidebar` | — | write | — | **#518, #519** · #555 | Resets the sidebar (removes the stored row) and returns the default |
| GET | `/api/layouts/dashboard` | — | read* | — | **#518, #519** · #555 | Stored dashboard layout (safely restored) |
| PUT | `/api/layouts/dashboard` | — | write | — | **#518, #519** · #555 | Saves the dashboard layout; a missing live-activity card → 400 |
| DELETE | `/api/layouts/dashboard` | — | write | — | **#518, #519** · #555 | Resets the dashboard to its default |
| GET | `/api/layouts/presets` | — | read | — | **#518, #519** · #582 | Built-in presets of both kinds (`default`, `minimal`, `focus`) with their layouts, plus the schema of both kinds (version, limits, allowed values, protected pages, live-activity anchor). No store opened |
| POST | `/api/layouts/:kind/reset` | **yes** | write | — | **#518, #519** · #582 | Resets one kind to `default` (row removed) or a preset (`minimal`, `focus`); body `{ presetId? }` only; `settings_change` gate, audit names kind + preset id only |
| GET | `/api/layouts/:kind/export` | — | read* | — | **#518, #519** · #586 | Returns the stored layout as `{ format: "solum-layout", formatVersion: 1, kind, layout }`; unknown kind 400 |
| POST | `/api/layouts/:kind/import` | **yes** | write | — | **#518, #519** · #586 | Imports one export document (strict `validateLayoutImport`: unknown key/format/kind, over 1 MiB, missing protected page/live-activity → 400, nothing stored); `settings_change` gate, audit `workspace layout <kind> imported` — never the layout. Other kind untouched |

### 3.14 Landing dashboard summary (#519) (1)

| Method | Path | `X-Solum-Request: 1` | Read-only | Sensitive | Issue | What it does |
| --- | --- | --- | --- | --- | --- | --- |
| GET | `/api/dashboard/summary` | — | read* | **no secrets** | **#519** · #571, #602, #603, #604, #612 | One live summary for the landing dashboard: `generatedAt` + seven isolated sections (`forestProposals`, `modelSuggestions`, `connections` incl. `google`, `cliPermissions`, `layouts`, `taskRouting`, `teamRbac`). Each section is read now from its own store; a section that throws becomes `{ available: false }` while the rest and the 200 stand. `cliPermissions` = `{ manual, auto, bypass, probesCount, lastProbedAt }` (#612, read directly — no CLI schema installed). **Only counts, booleans, provider ids, a preset word and UTC timestamps** — no page path/text, proposal text, task title/body, prompt, token, secret, account address (not even masked), Picker key, picked file name/id, CLI command/version/fingerprint/probe output, team policy rule or person name/id/key. The `modelSuggestions` check records nothing; `teamRbac` probes `sqlite_schema` and creates no team table. First read may lazily create the other sections' own tables (see §1.3) |

### 3.15 Team retrieval policy & team search (#159) (8)

| Method | Path | `X-Solum-Request: 1` | Read-only | Sensitive | Issue | What it does |
| --- | --- | --- | --- | --- | --- | --- |
| GET | `/api/team/rbac` | — | read | — | **#159** · #594, #610 · #607 | `{ teamEnabled, policy, policies, memberships }`: the active stored policy, every stored policy with id + revision, and each person's stored role and group keys. Personal workspace → `{ teamEnabled: false, policy: null, policies: [], memberships: [] }`. Since #610 it probes `sqlite_schema` and reads the tables directly — a legacy team workspace without the #159 tables answers empty and **no schema is installed**. Admin route: a presented `X-Solum-Member-Session` is 403 |
| PUT | `/api/team/rbac/policy` | **yes** | write | — | **#159** · #594 · #607 | Saves `{ id, policy }` as the active policy (revision +1 per save); validated with `validateRetrievalPolicy` before anything is audited/stored (400); audited with policy id + revision only — never the policy. 409 in a personal workspace. Admin route: a member session is 403 |
| POST | `/api/team/rbac/policy/active` | **yes** | write | — | **#159** · #594 · #607 | `{ id, active? }` switches a stored policy on (the only active one; default true) or off; unknown id 404; audited with the policy id only. Admin route: a member session is 403 |
| DELETE | `/api/team/rbac/policy/:id` | **yes** | write | — | **#159** · #594 · #607 | Removes a stored policy; unknown id 404; audited with the policy id only. Admin route: a member session is 403 |
| PUT | `/api/team/rbac/memberships/:personId` | **yes** | write | — | **#159** · #594 · #607 | Stores `{ roles, groups }` for one person (normalized/checked as the retrieval filter reads them; both empty removes the mapping); bad list/key 400, unknown person 404; audited with the person id only. Admin route: a member session is 403 |
| DELETE | `/api/team/rbac/memberships/:personId` | **yes** | write | — | **#159** · #594 · #607 | Removes a person's stored keys; unknown person 404; no-op without keys is not audited. Admin route: a member session is 403 |
| POST | `/api/team/rbac/evaluate` | **yes** | pure | no secrets | **#159** · #599, #610 · #607 | Dry run of the gate: `{ policy?, principal? \| personId?, items }` (≤ 100 items, each `{ id, path?, tags? }`) → `{ results: [{ id, allowed, reason }], allowedCount, deniedCount, policySource: "provided" \| "stored" \| "none" }`. Stores/changes/audits nothing, reads no document or page and (since #610) installs no team schema on any read path. Admin route: a member session is 403 |
| POST | `/api/team/search` | **yes (owner preview)** | write | — | **#159** · #605 · #607 | One route, two identities. **Owner preview** (no `X-Solum-Member-Session`): managed exact-workspace owner request (`taskAuthorized`) + `X-Solum-Request: 1`, body `{ personId, query, limit? }` (default 10, clamped 1–50) → `{ hits, heldCount, policyId, policyRevision }`; the person's first verified channel identity opens `team.ask` (agent `team_search_preview`) and one audit row (`team_search_preview`, actor `workspace_owner`) names the simulated person, policy revision and exact returned ids; 403 unproven, 409 personal workspace, 404 unknown person. **Member search** (`X-Solum-Member-Session: <token>`): the server resolves the verified member session to its bound active person (`MemberSessionStore`, #607) and opens `team.ask` as that person's verified channel identity (agent `team_search_member`); a body `personId` naming anyone else is 403 impersonation before any lookup/log/audit, one audit row (`team_search_member`, actor `team_member`) carries the session id, person, policy and exact returned ids — never the token; 401 invalid/unknown/expired/revoked session, 403 inactive/ambiguous/unbound identity, 409 personal workspace. `heldCount` only — never an id, title, path or text of what was held back. See §4.2 |

**Member sessions (#607, core `packages/core/src/team/memberSession.ts`).** `MemberSessionStore` is reached only from server
code: no HTTP route issues a token. A token is opaque random base64url (only its SHA-256 hash is kept, in daemon memory),
expires (12 h default, 7 d max) and can be revoked. Resolution re-reads the workspace on every request and fails closed on
expires/revocation, a switched-off person, an unknown/duplicated/missing/re-linked identity, no team, or another
workspace. `resolveVerifiedChannelPerson` is read-only with no DDL. Real SSO / a shared sign-in transport stays out of scope.

### 3.16 Scheduler, permissions, sent log, import/export, backups, sync, harness, reprise, removal, updates of the app (78)

| Method | Path | `X-Solum-Request: 1` | Read-only | Sensitive | Issue | What it does |
| --- | --- | --- | --- | --- | --- | --- |
| GET | `/api/scheduler` | — | read | — | — | Scheduler status: jobs, time zone, pause |
| GET | `/api/scheduler/own` | — | read | — | #638 | The user's own jobs: prompt, model, times or event, what they read, where the answer goes, their end. `places`: the connected chats, whether pages can start a job, and whether there are Tasks |
| POST | `/api/scheduler/own/preview` | — | read | — | #638 | `{ job }` → the job as it would be saved, its next three times, who reads in its chat, and `yes`, which stands for exactly that; saves nothing |
| POST | `/api/scheduler/own` | **yes** | write | — | #638 | `{ job, yes, proposalId? }` saves it; 409 when anything of it is not what `yes` stands for; one proposal makes one job |
| PUT | `/api/scheduler/own/:id` | **yes** | write | — | #638 | `{ job, yes, version }` changes it |
| DELETE | `/api/scheduler/own/:id?version=` | — | write | — | #638 | Deletes it with its history; the notes that it made stay |
| GET | `/api/retrieval-questions` | — | read | — | #743 | What Retrieval Eval asks the memory in use: each question with its page, who wrote it, where the page came last (`rank`, 0 for not found) or why it was left out |
| DELETE | `/api/retrieval-questions/:id` | — | write | — | #743 | Deletes a question that a model wrote; 404 for one of a saved case, which goes with the case |
| GET | `/api/rated-answers/:id/sources` | — | read | — | #743 | What a case of this rated answer can have to cite: `{ model, records }`, the records by title |
| GET | `/api/scheduler/:id/runs` | — | read | — | — | Runs of a job |
| GET | `/api/scheduler/:id/runs/:run` | — | read | — | — | One run's detail |
| GET | `/api/scheduler/:id/pipeline` | — | read | — | — | Pipeline view of a job |
| PUT | `/api/scheduler/:id/pipeline` | — | write | — | — | Saves the pipeline steps (version-checked) |
| POST | `/api/scheduler/:id/pipeline/reset` | — | write | — | — | Resets the pipeline to default |
| POST | `/api/scheduler/:id/runs/:run/stop` | — | write | — | #385 | Stops one running run |
| POST | `/api/scheduler/:id/stop` | — | write | — | — | Stops the job's current run |
| POST | `/api/scheduler/:id/toggle` | — | write | — | — | Enables/disables a job |
| POST | `/api/scheduler/:id/schedule` | — | write | — | — | Changes a job's schedule / memory trigger |
| POST | `/api/scheduler/:id/run` | own jobs | write | — | #638 | Runs a job now. One of an app plugin (`app-plugin:<plugin>:<job>`) needs `X-Solum-Request: 1` |
| GET | `/api/permissions` | — | read | — | — | Permission center: everything that is allowed |
| GET | `/api/permissions/log` | — | read | — | — | Permission log page (`before`, `limit` ≤ 200) |
| POST | `/api/permissions/revoke` | yes | write | — | — | Takes permissions back |
| GET | `/api/agent-asks` | — | read | — | — | Pending agent change questions, as `expired` the newest that nobody answered in time (`moreExpired` counts the others), and as `made` what agents have added in the last day, with their receipts |
| POST | `/api/agent-asks/:id` | yes | write | — | — | Answers an agent's change question |
| DELETE | `/api/agent-asks/:id` | — | write | — | — | Clears an agent ask that is unclear, or one that nobody answered in time. The same call is a new question then; it allows nothing |
| GET | `/api/sent` | — | read | — | — | "What leaves your computer" log (`before`, `limit` ≤ 200) |
| GET | `/api/sent/export` | — | read | ⚠ sent text | — | Exports the sent log (`format=json\|csv`), including kept text |
| GET | `/api/sent/:id/text` | — | read | ⚠ sent text | — | Returns the kept text of one sent entry |
| DELETE | `/api/sent` | — | write | — | — | Clears the sent log |
| POST | `/api/notes/preview` | — | read | — | — | Previews a notes import from one of `path`, `files` or `notion` (the id of a finished reading; 409 when it is gone) |
| POST | `/api/notes/import` | — | write | — | — | Imports notes with the `receipt` of the preview, and of its views those in `views` (identities; without it those with `ticked`); a `notion` reading is forgotten after it |
| GET | `/api/notes/notion` | — | read | — | #277 | The last reading of a Notion workspace: `{ id, running, read, known, files, ready?, stopped?, error? }`, or null |
| POST | `/api/notes/notion` | — | write | ⚠ takes a token | #277 | Starts reading Notion with `{ workspace, token, everyComment? }`; only outbound reads, nothing is written here. The token is in no answer; 409 while one runs or in incognito |
| DELETE | `/api/notes/notion/:id` | — | write | — | #277 | Stops a reading, or throws away what it has read |
| POST | `/api/notes/export` | — | write | — | — | Exports notes to a folder |
| GET | `/api/export/plan` | — | read | — | — | What a full data export would include |
| GET | `/api/export` | — | read | — | — | Current export progress |
| POST | `/api/export` | — | write | — | — | Starts a full data export |
| DELETE | `/api/export/:id` | — | write | — | — | Stops an export |
| GET | `/api/removal` | — | read | — | — | What Solum added to other programs (places), MCP URL, added entries — looks only |
| POST | `/api/removal/added` | yes | write | — | — | Takes back what Solum added to other programs |
| POST | `/api/removal/plan` | — | pure | — | — | Plans the removal steps for the chosen ids against the digest |
| GET | `/api/updates` | — | pure | — | — | **#134** What solumd knows of newer versions of the app; asks nobody |
| POST | `/api/updates/check` | — | write | — | — | Asks the one address of the build, needs `X-Solum-Request: 1`, as all of these but `waits` |
| POST | `/api/updates/download` | — | write | — | — | Begins to get `{ version }` as it was shown; `DELETE` stops it and leaves nothing |
| POST | `/api/updates/prepare` | — | write | — | — | Checks the archive again and makes a backup; answers `ready`, `waits` or `needsBackupFolder` |
| POST | `/api/updates/go` | — | write | — | — | The last look at what is running, right before the app ends solumd |
| POST | `/api/updates/waits` | — | pure | — | — | What is running now, for the way back to the version before |
| POST | `/api/updates/seen` | — | write | — | — | What is new was read |
| GET | `/api/backups` | — | read | — | — | Backup list, restore state, encryption state |
| POST | `/api/backups` | — | write | — | — | Makes a backup now |
| PUT | `/api/backups/encryption` | — | write | no secrets | — | Turns on backup encryption with `{ passphrase, seen }`; answers only `{ encryption: <id> }` (key material stays in memory/OS) |
| DELETE | `/api/backups/encryption/:id` | — | write | — | — | Turns off encryption for new backups |
| POST | `/api/backups/verify` | — | read | — | — | Verifies a named backup |
| POST | `/api/backups/restore` | — | write | — | — | Prepares a restore at the next start (`confirm: true` + seen workspace/folder/digest); while in recovery-only mode it needs managed authority + `X-Solum-Request: 1` + exact workspace header |
| DELETE | `/api/backups/restore/:id` | — | write | — | #385 | Cancels a waiting restore (managed authority + header in recovery-only mode, as above) |
| GET | `/api/sync` | — | read | — | — | Device sync status |
| POST | `/api/sync/look` | yes (managed) | read | — | — | What a yes would mean: `{kinds, dir?}` → `{look}` with counts, what stays, and `seen`. Writes nothing. Needs managed authority; the product gate answers 403 "Device sync is not available in this build." |
| POST | `/api/sync` | yes (managed) | write | — | — | Starts sync with `{dir, passphrase, name, kinds, seen}` of a look, 409 for any other — needs managed authority (else 403 "Authenticated workspace sync request required."); the product gate keeps 403 "Device sync is not available in this build." |
| PATCH | `/api/sync` | yes (managed) | write | — | — | Other kinds: `{kinds, seen?}`. Fewer at once, more only with `seen` of a look. 403 without a yes; product gate 403 in this build |
| DELETE | `/api/sync` | yes (managed) | write | — | — | Stops sync — needs managed authority; product gate 403 in this build |
| POST | `/api/sync/now` | yes (managed) | write | — | — | Syncs now — needs managed authority and a yes that still holds (else 403); product gate 403 in this build |
| DELETE | `/api/sync/devices/:id` | yes (managed) | write | — | — | Forgets a sync device — needs managed authority and a yes that still holds (else 403); product gate 403 in this build |
| POST | `/api/sync/conflicts/:id` | yes (managed) | write | — | — | Settles a sync conflict — needs managed authority; product gate 403 in this build |
| GET | `/api/harness` | — | read | — | — | Standing model rules (harness) |
| PUT | `/api/harness` | — | write | — | — | Saves the harness |
| GET | `/api/harness/versions` | — | read | — | — | Harness version history |
| POST | `/api/harness/versions/:id/restore` | — | write | — | — | Restores a harness version |
| POST | `/api/harness/preview` | — | read | — | — | Previews a harness change |
| POST | `/api/reprise/migrate` | — | write | — | — | Runs a Reprise migration |
| GET | `/api/reprise/import` | — | read | — | — | Reprise import progress |
| POST | `/api/reprise/import` | — | write | — | — | Starts a Reprise import |
| POST | `/api/reprise/size` | — | read | — | — | How much a Reprise import would bring, and the free space |
| GET | `/api/reprise/frames` | — | read | — | — | Whether old screens may have only a small picture, and whether this Mac app can read the movies with the full-size ones |
| POST | `/api/reprise/frames/size` | yes | read | — | no | What these pictures would take, from a few that are read and not kept |
| POST | `/api/reprise/frames` | yes | write | — | no | Brings them up to `atMost` bytes, the size that was shown. Progress and stop as for an import |
| DELETE | `/api/reprise/import/:id` | — | write | — | — | Stops a Reprise import |

---

## 4. UI wiring notes — what is not wired yet, and what to watch

### 4.1 None of the new batch is called by the desktop app yet

`apps/desktop/src` contains **no reference** to any path added by #517–#527, #159, #476, #600–#608
(`grep -rn "dashboard/summary\|layouts/\|team/rbac\|team/search\|forest-grants\|forest-proposals\|connection-grants\|cli-permissions\|connectors/\|annotations/\|models/suggestions\|tasks/routing" apps/desktop/src` → 0
route hits). Every one of the 82 routes in §2 is a daemon API waiting for its screen — a **wiring backlog, not a
user-facing feature** until a desktop screen calls it: Connections (Google card, grants, Picker), Settings → CLI
permissions, Settings → Models suggestions, Dashboard (layouts + summary), Tasks routing, Memory Forest
proposals, Team RBAC admin, the annotation overlay. Since then the Security view calls `/api/forest-grants` (list, allow,
revoke and decline).

### 4.2 Caveats the UI work has to carry

1. **`POST /api/team/search` now has a server-bound member path (#607), but it is still not enterprise sign-in.**
   With the `X-Solum-Member-Session` header the server binds the verified session token to one active person in
   `MemberSessionStore` (core), refuses a body `personId` naming anyone else with 403 (cross-member impersonation, no
   lookup/log/audit), opens `team.ask` as that person's verified channel identity (`team_search_member`), and audits
   `team_search_member` with actor `team_member`. A member session is 403 on every `/api/team/rbac*` admin route, even
   with the managed owner proof. Without that header, `POST /api/team/search` is the managed owner's local search-as
   preview as before (`personId` from the body, actor `workspace_owner`). What is still missing is real SSO and a
   shared transport: there is **no HTTP sign-in route that issues a session**, sessions live only in daemon memory, and
   the other unscoped daemon routes are not team-safe. Do not expose this as a shared server until a verified front end
   issues sessions server-side; do not treat it as enterprise completion.
2. **Team RBAC reads are read-only without DDL since #610 (merged 2026-12-30, `17310264`).**
   `GET /api/team/rbac` and the stored-policy/`personId` reads of `POST /api/team/rbac/evaluate` now probe
   `sqlite_schema` and read directly instead of calling `Team.of()`; a legacy team workspace answers
   `{ teamEnabled: true, policy: null, policies: [], memberships: [] }` with the schema untouched. The
   `/api/team/rbac/*` **writes** still call `Team.of()` and install the #159 tables on an older team workspace
   when the user saves something — that is the intended write path, not a read side effect.
3. **Google Workspace is verified against the fake server only.** `docs/connectors.md` §Tests: *no real Google
   account, client or Gmail API was used for this slice; the real-account check on the owner's machine is still
   to be done and recorded.* The Connections screen can be built against the responses above, but a real-account
   OAuth pass on a Mac (consent, loopback redirect, incremental scopes, Drive Picker with a real Cloud project,
   disconnect/revoke) is still outstanding.
4. **`GET /api/dashboard/summary` and the other new "read-only" routes are row-read-only, not schema-read-only.**
   First call on a fresh workspace may create the section stores' tables (`task_routing_audit`, `forest_proposals`,
   `workspace_layouts`, `connector_*`, `drive_picked_files`). The `teamRbac` (probe, #610) and `cliPermissions`
   (direct table read, #612) sections install nothing, and `GET /api/cli-permissions/probes` (direct table read)
   and `GET /api/layouts/presets` (no store) avoid it too. If a screen must be strictly no-DDL, open those
   stores' tables by a write path first or read the consequence in §1.3.
5. **Header split inside the new batch is not uniform.** Several new write routes do **not** require
   `X-Solum-Request: 1`: all of `/api/connection-grants/*`, `/api/connectors/*` except the
   Picker routes, `/api/cli-permissions` going to Manual and revoking,
   `/api/layouts/sidebar` + `/api/layouts/dashboard` PUT/DELETE, `/api/models/suggestions/*` except `unignore`,
   and all of `/api/tasks/routing/*` and `/api/tasks/:id/routing`. They still go through the local boundary,
   the workspace key check and (for changes) the `settings_change`/`delete_record` audit gate. Do not send the
   header only on the routes that need it, and do not assume a header is mandatory because a neighbouring route
   has it — send `X-Solum-Request: 1` on every non-GET app request (harmless on these) and the exact workspace
   header the app already uses.
6. **Workspace-key guard (409).** `GET /api/models/suggestions`, every suggestion decision, `GET /api/local-models`
   receipt issuance, and the model download/remove routes check the `X-Solum-Workspace` header against the open
   workspace and answer 409 "Solum has another workspace open now…" on mismatch, and on a recovery-only or
   restored workspace. `GET /api/models/suggestions/summary` and `state` do **not** need the header; `summary`
   also never records, so poll it, not `suggestions`, for a badge.
7. **`GET /api/models/suggestions` writes the snapshot.** It is the one "GET" in the suggestions group that
   records `model-updates.json` (and prunes expired snoozes) when the workspace header matches. A screen that
   opens Settings → Models calls it, and so does solumd once a day (`startModelLooks`). What it finds stays
   `pending` and in the bell (`new_models` in `GET /api/notices`) until the user decides; the dashboard section
   calls `summary` instead and records nothing.
8. **Local model delete is two-step and exact.** `GET /api/local-models` must be called with the workspace header
   to receive a `generation` receipt (valid 120 s, bound to the endpoint); `POST /api/local-models/remove` must
   carry `{ endpoint, generation, model, digest, sizeBytes }` exactly as listed and the model must not be
   `loaded` (409 otherwise). After #476 the daemon also refuses (409) while a chat, schedule, Task or download
   references the model; call `GET /api/models/local/:id/references` to show the user why before offering delete.
9. **`POST /api/team/rbac/evaluate` and `POST /api/annotations/context|image-policy` are pure but still need
   care with bodies.** `evaluate` requires the header and only accepts `policy`/`principal`/`personId`/`items`
   (≤ 100 items of `id`, `path`, `tags`); annotations require v1 annotations, refuse over-limit fields with 400
   rather than clipping, ignore privacy fields in `/prepare`, and never echo values in errors.
10. **Task routing vs. private mode.** `PUT/DELETE /api/tasks/:id/routing` and `plan` merge caller "what-if"
    conditions on top of the workspace's real readings, but private mode (`privateOnly`, `localOnly`) always wins;
    quota headroom stays `"unknown"` unless a fresh limit report confirms `true`, so Auto will not send to cloud
    on an unknown signal. `POST /api/tasks/routing/plan` writes only with `record: true`.
11. **Layouts: only reset and import are gated.** `PUT /api/layouts/sidebar` / `dashboard` and `DELETE` on them
    are not behind `X-Solum-Request` (strict validation is the guard); `POST /api/layouts/:kind/reset` and
    `/import` are. Both `PUT`s take the layout itself as the JSON body and refuse unknown keys (400).
12. **`DELETE /api/conversations/:id` is registered twice** (lines 2728, 2732). The first (which runs
    `refuseLegacyHome` before deleting) answers; the second is unreachable. Nothing to call differently — noted
    so a grep of `app.ts` is not read as two behaviours.
13. **Non-GET `/api/sync*` needs managed authority and is still switched off in this build by `DEVICE_SYNC`.** Without the managed
    launch credential, `X-Solum-Request: 1` and the exact current `X-Solum-Workspace` the answer is 403
    "Authenticated workspace sync request required." (401 with no launch credential, 409 for a stale workspace).
    With all three the product gate answers 403 "Device sync is not available in this build." `GET /api/sync`
    still answers status, with `unavailable`. With the gate open, everything that sends still needs a yes (`agreed` in `sync.ts`).
14. **`/api/task-runs*`, `GET /api/desktop/context`, `POST /api/records/:id/auto-summary/retry`** answer 403 to a
    plain loopback call: they require the managed launch credential **plus** `X-Solum-Request: 1` **plus** the
    exact `X-Solum-Workspace`. They are for the packaged/managed app only.
15. **Sensitive responses to keep out of logs and screenshots:** `POST /api/inbox/agents` and
    `POST /api/inbox/agents/:id/token` (the only answers carrying an inbox token — show once, never store in the
    UI log), `POST /api/devices/code` (`code`), `GET /api/connectors` and `GET /api/connection-grants`
    (`account.account` full address on the owner list — prefer `GET /api/connectors/google/status`'s
    `accountLabel`), `GET /api/sent/:id/text` and `GET /api/sent/export` (kept outbound text).

### 4.3 The `X-Solum-Request: 1` set, for reference

Beyond the 81 `startsPrograms` routes (`yes` in the tables), these handlers check the header themselves:
`POST /api/annotations/prepare`, `POST /api/annotations/sent`, `POST /api/cli-permissions/audit/prune`,
`POST /api/cli-permissions/probes/prune`, `POST /api/forest-proposals/prune`, the seven changes under `/api/forest-grants`,
`POST /api/layouts/:kind/reset`, `POST /api/layouts/:kind/import`,
`POST /api/models/suggestions/unignore`, all three `/api/connectors/google/drive/picker-config` non-GET routes,
`POST /api/connectors/google/drive/picked`, `DELETE /api/connectors/google/drive/picked`,
`DELETE /api/connectors/google/drive/picked/:fileId`, what decides about the access of an agent (`decidesAccess`: every
`POST` of `/api/connection-grants*`, and approve/reject of `/api/forest-proposals/:id`), the seven writes/evaluate/search of `/api/team/*`
(not `GET /api/team/rbac`; the member-session branch of `POST /api/team/search`, #607, is authenticated by `X-Solum-Member-Session` instead). Conditional: `POST /api/chat` with `sessionId`, `POST /api/recording/end` with
`completed: true`. Managed: the eight `/api/task-runs*` routes, `GET /api/desktop/context`,
`POST /api/records/:id/auto-summary/retry`, `POST /api/speech`, `POST /api/speech/language`. For the app: `retry` above, `GET /api/speech/setup`, both of `/api/speech/program` and the three `/api/speech/models*`
routes also work in a `solumd` that is not managed, with `X-Solum-Request: 1` and the exact `X-Solum-Workspace`. In **recovery-only mode**, every non-GET route still allowed
(`POST /api/backups/restore`, `DELETE /api/backups/restore/:id`, `POST /api/recovery/continue-empty`) also needs
the managed credential, `X-Solum-Request: 1` and the exact `X-Solum-Workspace` (403 otherwise).

---

## 5. Verification

- Route count: `grep -o 'route("[A-Z]*", "[^"]*"' packages/daemon/src/app.ts | wc -l` → 334 registrations; this
  document lists all 333 distinct pairs (the duplicate `DELETE /api/conversations/:id` once, noted above).
- Every table row's path and method is in `app.ts` at `2db28428`; §2's per-issue counts sum to 82 new routes
  (6 + 10 + 1 + 4 + 19 + 13 + 9 + 11 + 8 + 1, with the dashboard summary counted under #519 and the layout routes
  under #518/#519).
- `node scripts/hot-files.mjs` → `No hot files touched (see AGENTS.md).` (`app.ts` is a hot file and is not
  changed by this document; `docs/` is not a hot group).
