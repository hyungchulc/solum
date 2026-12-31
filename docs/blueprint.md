# Solum Engineering Blueprint

Date: 2026-12-28 (KST)
Status: Authoritative v2

## 1. Architecture Overview

```mermaid
flowchart TB
  subgraph UI["Solum Desktop Shell (Tauri v2 + React/Vite/Tailwind)"]
    Chat["Home Chat + Drag & Drop + Live Dashboard"]
    OneDBView["One DB (Table / Board / Gallery / Calendar / Dashboard)"]
    MemUI["Memory Hub (Forest / LLM Wiki / Migrate)"]
    SchedUI["Unified Scheduler & Evals"]
    ConnUI["Connections (Channels / Grok Bot / Muse / Pickle / Reprise)"]
    SecUI["Privacy & Provenance Gate"]
  end

  subgraph Daemon["solumd (Local HTTP + SSE + MCP JSON-RPC 2.0)"]
    API["REST + Drag-and-Drop Upload API"]
    MCP["MCP Server (/mcp + stdio)"]
    Gate["Provenance Execution Gate"]
    Filter["Pre-Ingest Exclude Filter"]
    Router["Model Router (Claude / Codex / Grok / Gemini / Ollama / Local)"]
    Sched["Unified Scheduler (Single Owner + Nightly + Evals)"]
  end

  subgraph Storage["Local-First Storage (~/.solum)"]
    SQLite["SQLite WAL (One DB + Attachments + Runs + Audit)"]
    Forest["Memory Forest (01-xltm .. 05-daily)"]
    Wiki["LLM Wiki (index.md, entities/, topics/, log.md)"]
    Uploads["Attachments Store"]
  end

  UI --> API
  GrokBot["Grok Bot / External MCP Clients"] --> MCP
  API --> Gate
  MCP --> Gate
  Filter --> SQLite
  Gate --> SQLite
  Gate --> Forest
  Gate --> Wiki
  Sched --> Gate
  Router --> API
```

## 2. Repository Layout

```text
solum/
├── docs/
│   ├── design.md
│   ├── blueprint.md
│   └── decisions.md
├── packages/
│   ├── core/                 # @solum/core: One DB, Memory Adapters, Security Gate, Scheduler, Reprise, Adapters
│   └── daemon/               # @solum/daemon: HTTP API, File Upload, MCP JSON-RPC 2.0 Server
├── apps/
│   └── desktop/              # React + Vite + Tailwind UI + Tauri v2 Rust shell (src-tauri/)
├── screenshots/              # Verified screenshots of the running UI
├── package.json
├── pnpm-workspace.yaml
└── README.md
```

## 3. Core Contracts

### 3.1 Provenance Execution Gate (`packages/core/src/security/provenanceGate.ts`)
- Every input carries a `ProvenanceTag`:
  - **Trusted**: `user_direct`, `approved_plan` (must carry explicit `approvalId` bound to exact action + target).
  - **Untrusted (Data Only)**: `web`, `mail`, `contacts`, `calendar`, `drive`, `docs`, `sheets`, `slides`, `forms`, `meet`, `tasks`, `message`, `notification`, `ocr`, `file`, `tool_output`, `agent_service`.
- Every protected action (`send_message`, `send_email`, `http_post`, `shell_exec`, `delete_record`, `memory_commit_upper`, `vm_command`, `agent_service_call`) passes through `evaluateExecutionGate(request)`.
- Default-deny: any untrusted provenance is rejected and logged to the security audit table, regardless of payload text.

### 3.2 Pre-Ingest Exclusion Filter (`packages/core/src/security/ingestFilter.ts`)
- Runs before Reprise capture, notification ingest, or attachment indexing.
- Evaluates `excludeApps` (bundle ID / process / app name patterns) and `excludeNotifications` (app + title/body keyword patterns). Blocked items are dropped before persistence.

### 3.3 One Database (`packages/core/src/db/oneDb.ts`)
- Uses Node 24's built-in `node:sqlite` (`DatabaseSync`) in WAL mode—zero native C++ build friction across macOS, Linux, and Windows.
- Tables include `records`, `attachments`, `record_links`, `record_changes`, `trash`, `trash_links`, `saved_views`, `dashboards`, `conversations`, `conversation_turns`, `captures`, `recordings`, `transcripts`, `meeting_summaries`, `scheduler_jobs`, `scheduler_runs`, `model_usage`, `sent_requests`, `mcp_servers`, `channel_connections`, `memory_vectors`, `security_audit` and `settings`; the schema lives in `packages/core/src/db/`.
- Declarative live dashboards store widget definitions (`kpi`, `status_bar`, `record_list`, `timeline`) evaluated dynamically against One-DB queries. A row with a `version` is a widget of the user's own ([format](widgets.md), `packages/core/src/widgets/`), with more kinds of parts, and is no dashboard in any list.

### 3.3.0 Record search (`packages/core/src/db/recordSearch.ts`)
- A full-text index in the same database ranks records by BM25. Korean, Chinese and Japanese are split the same way as in memory search, so 회의 finds 회의는.
- Triggers note every change, and the next search indexes it. Deleting a record takes it out of the index at once.
- The search history stores which records were found, not their text. Opening a saved search does not search again.
- The desktop Search action queries records and the active reachable memory instance together, showing independently ranked groups rather than mixing incompatible scores. Record filters apply to records only. Memory excerpts, path/line and score details are displayed locally and are not added to record answers or stored in saved search results. Memory changes invalidate earlier memory hits; opening the source uses the same instance. A custom memory plugin runs code with the user’s rights and may use a network, so this Search action includes it only after explicit instance-bound opt-in. The Memory view links back to Search instead of running its own live query.
- `POST /api/search/ask` (`packages/core/src/models/recordAnswers.ts`) answers a question from records: the chosen model plans the search before it sees any record, Solum searches, and the model answers with a number for each source.

### 3.3.0 Captures and storage (`packages/core/src/db/storage.ts`)
- `GET /api/storage` says what captures take, by app and month, and what the workspace takes on disk.
- Captures are kept forever unless the user sets `advanced.dataRetentionDays`. Then the nightly job removes older ones, and an import leaves out what is already too old. `POST /api/storage/clean` does it once, and without `confirm` only says what it would remove. That plan has a `receipt`: with `before`, `receipt` and `confirm`, exactly the captures of the plan are removed, or none when they have changed. With `olderThanDays` and `confirm`, it goes by the age alone at that moment.
- A bookmarked capture is never removed by age, and neither is one with a status other than inbox or archived. Each batch checks that in the same step as it removes, so a bookmark set meanwhile counts.
- Removing a capture takes its files, its index entries and its saved search hits with it, and the space goes back to the disk. A file that cannot be removed is remembered and tried again. The page that an import made for it in memory stays, because pages follow the memory's own rules.
- `advanced.shrinkCapturePicturesDays` (7 at first, 0 keeps them as they are) makes pictures of old captures half their width and height every night on a Mac (`packages/core/src/timeline/pictureStorage.ts`), using the system `sips` program directly and never on battery power or during a recording. The power source is read every time and anything other than a clear "AC Power" (a failure, a UPS, an unfamiliar answer) counts as unknown, so nothing runs then. Recording, power, the setting and the cutoff are checked again for every picture and once more in the step that takes it over, so a recording that starts or a setting that is turned off stops a run that is going on. Only a file directly inside the real `uploads/` folder of the workspace is touched (a link in `uploads/`, in its ancestors or at the picture is refused); the new picture is written into a private temporary folder of its own (created exclusively, before anything is recorded), read back and checked, given its final name without ever replacing anything already there, and its identity and size and the source's are checked again before the database points at it. One run at a time works on a workspace across processes: it holds an SQLite write transaction on a lock file of its own (like the scheduler's job lock), which the system drops however the process ends, and a second run stops with `busy` without touching anything. It is the `old_pictures` step of the nightly job (on by default, after old captures and before old sound, switchable and reorderable like the other steps). The temporary folder's and encoded file's identities (device and inode), and the phase the picture has reached, are recorded in `picture_compaction_pending` before anything can be removed; when the database takes the picture over, the original file's path, device, inode and size are recorded in the same transaction, and the original is never put on the generic, pathname-only `deleted_files` list. Cleanup removes the original only while the file at that path is still the recorded identity and nothing else uses it; a file that was moved away and replaced by something else is left alone and the note stays. Recovery removes a folder or file only while it is still exactly the recorded inode (never a symlink, a different file or a path without a recorded identity) and keeps an unresolved note in place on any collision or doubt, including a final name that an unowned file took before the exclusive link could be made; a note is deleted only once everything it owns is gone, or the database took the picture over in the same transaction and the recorded original is removed. A capture that is bookmarked or in use keeps its full picture, and each picture is looked at once.

### 3.3.0 Notes (`apps/desktop/src/components/NotesEditor.tsx`, `markdown/editing.ts`)
- The notes of a record are Markdown in `body`, exactly as typed. There is no second format, so search, export and agents read the same text.
- A record opens with its notes as they look, shown by the same component as answers in the chat. HTML stays text. Ticking a box changes that one line and is saved at once, unless the notes have changes that are not saved yet.
- The form saves only the fields that were changed in it, and tells solumd what they were (`seen` in `PATCH /api/records/:id`). When one is something else by now, nothing is saved, and the user sees what is stored and chooses. The check and the write are one transaction.
- `/` at the start of a line opens the menu of blocks. A menu, a shortcut or Enter in a list never acts while an input method makes a syllable.
- A link to a record is `[title](solum://record/<id>)`. Outside of notes it stays text.
- `properties` that are text, numbers, dates or yes and no have fields. Other values are shown and kept. Those of a capture cannot be changed, because imports find their captures by them.

### 3.3.0 Tasks that repeat (`packages/core/src/calendar/repeat.ts`, `packages/core/src/db/repeats.ts`)
- `records.repeats` (`repeat` of a record) is the one field for it: a rule in the words of RFC 5545, the day that the series means for this one (`at`, with the time on the wall when there is one), the id of the series, and `fromDone` when the next one counts from the day it was done. `recurrence.ts`, which reads the rules of calendars, is the only thing that works out dates.
- Each time is a record of its own, and only one of them is open. **Done** closes it and makes the next in the same transaction, whoever set the status: the form, the board, a task list or an import. The closed ones stay, with when they were done. Opened again, the next one goes to the trash as long as nobody has touched it, and comes back from there. The next one gets the title, the notes with their boxes unticked, the priority, the tags, the properties and what it is part of, but no files and no star.
- **Skip this time** closes one without having done it. **Stop repeating** takes the rule away. In the archive or in the trash, a task has no next one until it is out again.
- The next one is never in the past. Whoever has missed three months has one task, "since 5 January", and after it the next date to come. A day counts until its end, so one that is due today is done along with it. A time counts until it comes.
- **Decided**: on the 29th, 30th or 31st, a shorter month means its last day, and 29 February is the 28th in other years. This is written as `BYMONTHDAY=28,29,30,31;BYSETPOS=-1`, which every calendar program reads in the same way. A day is a day in every time zone. A time stays at its hour of the clock of the computer on which the next one is made. When the clocks go forward over it, it is as much later that day; when an hour comes twice, it is the first.
- An end after a number counts the missed ones too. `COUNT` of a task is what is left, with this one.
- A changed title, text, priority, tag, property or date of an open one asks: only this one, or all that follow (`scope` in `PATCH /api/records/:id`). For only this one, the field keeps what the series has. Without a scope, as from the board, a date is for this one and the words go on. Another rule always counts from this one on.
- The id of the next one comes from the series and its day, so two synced devices on which one was done make one task.
- Rules that Solum can say in words: every n days, weeks on chosen days, months on a day, the last day or a weekday such as the second Tuesday, and years. Another one, from a list that is not read any more or from a file, stays as it is, and Solum goes by it where it can. The form shows it and offers only to skip or stop.
- From words in Home (`homeChanges.ts`), a task can repeat from the start: the model writes the rule and its first day, Solum checks both as the form does, and the receipt says how it repeats, with Undo. A rule that Solum does not know, or one without a day, makes nothing. How a task that is there already repeats is changed only in its form. Undo of *done* takes the next one away again, as long as nobody has touched it.

### 3.3.0 Links and views (`packages/core/src/db/recordLinks.ts`, `recordViews.ts`)
- A record can be part of others, such as a task of a project. `record_links` holds this, and `partOf` of a record names them. It has one direction and no kinds, and a link that would close a circle is refused, over any number of records. A restore from the trash leaves out a link that would close one now. The other record shows its parts with a count, the share that is done and the next due date. These are computed from the records each time and are not stored.
- The share that is done leaves out archived records, as on a dashboard. A record in the trash is not counted.
- `saved_views` keeps how One DB shows records under a name: layout, filters, order and board columns. `recordViews.ts` checks and applies a view, in the app too, so a view means the same everywhere. A view that cannot be read, such as one of a newer version, is left out and not shown without some of its filters. `imported_views` says which view of Notion became which one, so that a later import makes none twice.
- `madeBy` tells who or what has made a record, from its provenance and what each source writes into it. Nothing is stored for it. What adds records by itself is listed in [decisions.md](decisions.md).
- `GET /api/attachments/:id/image` gives a picture for the gallery, by what the file starts with: PNG, JPEG, GIF or WebP, up to 15 MB. An SVG is refused, because it can hold scripts. The gallery asks for two at a time, only near the screen, and keeps a small copy while it is open.

### 3.3.0 Trash and history (`packages/core/src/db/recordTrash.ts`)
- Deleting a record moves it, with its attachments, bookmark and history, into one row of `trash`. It is no longer in `records`, so no list, search, dashboard or cleanup has to leave it out. Its files stay until it is removed for good.
- Removing for good, one record or all of the trash, asks in the app first and is audited as `delete_record`. "Empty Trash" removes only what the list held when the user saw it.
- `advanced.trashRetentionDays` empties old trash every night. It is 0 at first, which keeps everything. Captures in the trash follow `dataRetentionDays` as well, by when they were taken, with the same rule as in One DB: one that was bookmarked or in use when it was deleted is left to `trashRetentionDays`.
- The same step removes deleted memory pages by `trashRetentionDays`, and earlier versions of memory pages by `advanced.versionRetentionDays` (0 at first), see 3.4.
- What a deleted record was part of, and what was part of it, waits in `trash_links`. When both records are in the trash, the link comes back with the later one.
- `record_changes` keeps what the changed fields were before each change by the user, 200 per record. Going back to an earlier version is a change too. What an import does to its own captures is not noted, because that would keep every reading of a screen.

### 3.3.1 Settings (`packages/core/src/settings/settings.ts`)
- Every setting has a type, a default and a check in one place. Each changed setting is a row of the `settings` table, named like `appearance.theme`. Reads go to the database, so a change applies at once in every process on the workspace.
- `STAGED_SETTINGS` names the settings that nothing obeys yet. The daemon refuses to save them, and the UI should show them as not available. The change that makes a setting work takes it off the list.
- A message goes to a model outside Solum only after the user picks that model or turns Auto on.
- Auto stops asking a model when the monthly budget (in reported dollars) or the soft limit of that model (in tokens) is reached, until the reset day in Settings. Both are checked before each attempt, from what Solum has recorded. They are no hard cap and not the provider's quota: a request counts once it has finished, so a large one or several at once can go past them. What a provider does not report is estimated or missing, and a model that the user picks is always asked.
- `limits.ts` reads what the programs say about their own limits, along with an answer. Claude prints `rate_limit_event`s in its `stream-json` output, with the share used and the reset of the 5-hour and weekly windows. `codex exec --json` prints neither. Only its error at a limit says when to try again, in local time. OpenCode names a limit only when it is reached, and not until when. Fields and names that are not in the lists there give no value. Nothing else of these events is kept.
- `quotaStatus.ts` and `usagePrograms.ts` ask the programs for their usage, when the window comes to the front or the user presses the button: a fixed command, no prompt, 20 seconds and 128 KB at most. Codex starts with the switches of every other request (`CODEX_OFF`: no plugins, apps or hooks). After its answer a program gets two seconds to end by itself with its input closed, then SIGTERM, and a second later SIGKILL, for its whole process group. When solumd ends or the check is stopped, SIGTERM comes at once. A program whose help does not list the command is not started with it, because an unknown word could be a prompt. A form that is not the known one gives no number, never 0%.
- `models/choice.ts` decides whom to ask, as pure functions of the settings, the last reports and a clock. Quota sorts by percent a day that can still be used until the reset (the tightest limit of a program counts, without the reserve of `models.reserves` until 24 hours before the reset). The reports are those that came with an answer and those that came of asking (`quotaStatus.ts`), with the source and the time; the newest one of a window counts, whichever way it came. A program is not asked for a message: its number is as old as the last check, and the reason says when that was. A check that fails or gives no number changes nothing, and a program that is signed out loses its numbers. Every account of a program has numbers of its own, and those of somebody who was signed in there before no longer count. Antigravity names its groups in words, so nobody knows which one a message uses up: the one with the least left counts, and one that is used up does not close the others. A share counts for a fifth of its window. After that, after a reset or with no report the program gets the rate of a week used evenly, and says that it is unknown. The same holds when only its 5 hours are known and have more room than that, because they say nothing about the week. Equals take turns after the one that answered last, and one that is busy comes later. Those with only the reserve come after all others, and those at their limit are skipped until the reset. Models on this computer come last. With the fallback off nobody is skipped, so there those at their limit come after them.
- Auto with `models.autoDifficulty` picks a strength (light, standard, top) and a level of thinking, within the range of the role. `models.tierModels` has the program's own names for the strengths. An equal of another program comes before another strength, and no program is asked twice in one request. The model of a role (`models.taskOverrides`) comes before both modes, and a model picked for the message before everything. Without `autoDifficulty`, Auto does what it did before there were strengths.
- How hard a message is gets guessed from its length and from words that ask for care, for speed or for a kind of work. The guess is the same in every language: a letter of Korean, Chinese or Japanese counts as two and a half (`lengthOf`), because the same question takes that many fewer of them, and each kind of word has its Korean and Japanese forms. `sameNeed.test.ts` holds 33 everyday questions in three languages to one result each. The words are matched and not understood, so one inside what is asked about still counts. What a program did not report is estimated with four letters of English, or one of these three languages, for a token.
- `runRouted` looks at the budget, the limits, the list and, for Quota, the order again before each attempt. All but the order is looked at once more right before the call goes out, and a message that stays here (explicitly, or because Auto or Quota picked a model of this computer, as the preset \"here\" does) goes out only when Ollama says at that moment that the model runs on this computer at a loopback address, with no redirect; a list that fails, is empty or says another computer holds it back then. A model that the user picks out there is asked there, as they chose. Nothing is reserved for a request that is on its way: two at once can meet the same limit, and the one that is refused goes on to the next. A program whose last call failed is asked first whether it is signed in. `paced` is for requests that nobody waits for. They never get the reserve.
- The result of a program decides, not how it ends. When its output holds one that the program itself calls final and successful (`isFinal` in `providers.ts`), that is the answer, also with an exit code that is not 0. The code and the last line of its error output stand beside the request in the usage. One that is cut off, says that it failed, came with a tool that it must not have, or was stopped by the person is an error as before. What a program says that it used is counted in every case.
- `model_limits` holds the last report for each window, with its time. A window that has started over since is not shown as used. Only a report that allows the same window takes back that it was reached. One without a status, with a word that Solum does not know or about another window does not. An answer ends every limit, except one that is only for other models of that program than the one that answered. When a limit was hit and the program said until when, Auto passes over that model until then without asking it, until it has answered a request that the user sent to it by hand, or until a reading that began after the refusal shows room in every limit that counts for the model (`limitChecks.ts`). A reading that failed, is incomplete, is about a window that is over or is older ends nothing. When the program refuses again though its number shows room, it is left alone for one hour, then two, four and so on, at most a day and never beyond the time that it gave; an answer, a sign-out or a number that says used up ends that. This stands in the row `*` of the program in `model_limits`, so it is there after a restart. `limitWatch.ts` in solumd looks every ten minutes, give or take one, only at Claude Code and Codex, only while Auto would otherwise ask them, and not in incognito or while only models on this computer may be used. Without such a time Auto asks it again with the next message. The skipped model keeps its limit in the routing of the answer, so the line under it stays.
- When a reset is known, the error is in Solum's words, because those of the program can hold offers to buy more. In every other case the program's own message is shown, as for any other failure. No argument that Solum passes can agree to paid use, and its input is only the request. An account that allows paid extra use at its provider can still use it: that choice is made there, and Solum neither reads nor changes it.
- Outside agents (MCP) may change appearance only. Changes to privacy, trust or model settings are denied and audited.

### 3.3.2 System harness (`packages/core/src/models/harness.ts`)
- Every call to a model that writes answers starts with Solum's own rules, then the user's rules for every model, then the user's rules for that model. Among the user's rules the later ones win. None of them changes Solum's own, such as that notes are data. Solum Local does not write answers, so no rules apply to it.
- Rules can also be for a kind of message, such as `task:coding`. They come after the rules for the model, and `task:local_private` comes last. The kind is what the router takes a message for.
- An answer and its row in `model_usage` name the versions of the user's rules that the model got. Those are the user's rules only: Solum's own text can change with a release and has no version here. An answer that Solum wrote itself names none. A question about records makes two calls, one that plans the search and one that answers. Each has its own row, and the answer names the rules of the second.
- Each save is a version. Going back saves the old text as a new version. The preview is the exact text the model gets.
- Rules are the user's own. No MCP tool can change them.

### 3.4 Pluggable Memory Contract (`packages/core/src/memory/`)
All adapters implement `MemoryAdapter`:
- `search(query, options)`
- `read(path, lineStart?, lineEnd?)`
- `timeline(options)`: with `author`, only what that one wrote. `onAuthors` hears of all of them.
- `proposeWrite(input)` (requires `baseRevision`, `authorModel`, `provenance`, `evidenceRefs`; an agent also gives `agent` and `session`)
- `commitWrite(proposalId, actor, provenance, approval?)` (trusted STM/Daily writes commit on proposal; everything else waits for the owner). Passes through the Provenance Execution Gate with the proposal id as target, so `approved_plan` needs an approval for that exact proposal. A proposal goes stale when its own page changes, not when another page does.
- `rejectWrite(proposalId, provenance)` (`user_direct` only)
- `rollback(revisionId, actor, provenance, seen?)` (`user_direct` only): the page gets the text from before that change, as a change of its own. Without `seen`, only a page that is as the change left it. With it, the page that the user has looked at beside the earlier text, compared inside the lock.
- `versions` (`memory/versions.ts`, only where Solum keeps the pages): the history of a page, its texts, deleting with a way back, and `forgetting` / `forget`, which remove earlier texts for good, exactly what was listed under a digest. A deleted page is no copy anywhere: it is one whose last revision is its deletion, so the trash is read from the revisions.
- `forgetOld({ versionDays, trashDays })`: the nightly run, for every memory in reach. A page in the trash keeps its last text for the days of the trash, whatever the days for versions are. The text of an addition that is all still on the page stays, because it says who wrote those lines.
- Entries of a search and of the timeline have `authors` (`memory/authors.ts`). For Solum's own pages they are worked out from the proposals and their revisions: whoever has brought a line that was not there before. An Agent Memory Forest has them in its pages, and only names of its agents count. An empty name is somebody unknown.
- `exportEntries()` / `importEntries()` (enables lossless migration between Memory Forest, LLM Wiki, and future adapters)

Implementations in v1:
1. **MemoryForestAdapter** (default): Hierarchical markdown (`01-xltm`, `02-ltm`, `03-mtm`, `04-stm`, `05-daily`) managed automatically behind the UI.
2. **AgentForestAdapter** (connect existing): A forest kept by the `agent-memory-forest` package (`01 xltm`, `02 ltm`, ...). Read-only, through its `forest` command, so its reader scopes, masking and retractions still apply. Without a `reader` only shared trees are visible.
3. **LlmWikiAdapter**: Karpathy-style markdown wiki (`index.md`, `entities/`, `topics/`, `log.md`) with automatic cross-link index updates.
4. **PluginAdapter**: Runs a user's [memory plugin](memory-plugins.md), which only stores pages. Its kind is `custom:` and the plugin's id.

### 3.4.1 Memory search (`packages/core/src/memory/retrieval.ts`)
The `memory` settings choose how the active memory is searched, for chat, the Memory view and agents alike.
- **Keyword** ranks pages by the words of the query (BM25).
- **Vector** compares pages with the query by meaning. It needs an embedding model in Ollama on this computer, named in `embeddingModel`. One that runs anywhere else is refused, because it would get every page. For Korean and English together, `bge-m3` is a good choice.
- **Hierarchy** finds pages by their names, folders and headings, then follows the links on them, two steps far.
- **Hybrid** (default) adds the three up by their weights. Without an embedding model, it uses the other two.
- `rerank` looks at the best pages once more and prefers those with the words of the query close together. It uses no model.
- Each hit says in `scores` what every part gave it, from 0 to 1.
- A hit cites what counted most for it: the line that matches the words, or the whole passage that is similar in meaning (up to 600 characters).
- How similar two texts are depends on the model, so a page counts by how far it is above the typical page. Vector alone therefore always finds the closest pages, also for a question that the memory does not answer.

Vectors are stored in One DB, under a hash of the page. They are made on the first search and when a page changes. A search waits two seconds for new ones at most. Vectors of a changed or deleted page go away with the next search, and all of them when `embeddingModel` is emptied. If Ollama does not answer, the words decide alone, and the memory status says why.

A connected Agent Memory Forest and a plugin with its own `search` keep their own way of searching.

### 3.5 Unified Scheduler, Nightly Maintenance & Evals (`packages/core/src/scheduler/`)
- Enforces **one executor owner per job** (`solum_daemon | external_mcp | disabled`) and detects schedule overlaps.
- Jobs, runs and claims live in One DB. `solumd` checks for due jobs; the stdio MCP process never starts one by itself.
- Schedules are five-field cron in the zone of `scheduler.timeZone`, or the machine's when that is empty. The machine's zone is looked up again before each check, so jobs and the days and months of budgets follow a computer that travels. `scheduler.enabled` pauses every job. After a pause or a change of `scheduler.timeZone`, nothing is caught up.
- `GET /api/scheduler/:id/runs` is the history of one job, with the scores of the evals.
- The jobs of [app plugins](plugins.md#jobs) are rows of the same table with the type `app_plugin`. While a plugin may not run its jobs, their owner is `disabled`, so none is claimed. `AppPlugins` writes that in the same transaction as the switch or the permission, runs them, and checks both again right before.
- A job of the user can wait for something in place of a time (`packages/core/src/scheduler/ownEvents.ts`): `@event-begins`, `@event-ended`, `@task-due`, `@meeting-summary` or `@page-changed` stands in `schedule`. Nothing sends a signal. Each look of the scheduler compares what is there with what the job has dealt with: things with a time by the same cursor as slots, summaries and pages by hashes in `scheduler_seen_memory`. Both are set anew when the job or the schedule is switched on. All that has happened is one run, at most once in 15 minutes to a day, as the user chose.
- Each time slot is claimed in SQLite before its run, so it never runs twice. A crash in the middle of a run loses that slot.
- After sleep or downtime, only the latest missed time of each job runs. A run that begins five minutes or more after its time, or after earlier times without a run, keeps that with it (`scheduler_runs.late`): the time it was planned for, how many times before it had no run (counted up to 20), and why. The reason is only what the program has seen of itself since it began: it was started later, it did not go on for a while by the clock and by a watch that nobody can set (sleep), safe mode, incognito, or a job that still ran. Without that it says that it does not know. A run that was cut off keeps no such note. A job that was just added, enabled, rescheduled or handed to Solum waits for its next time.
- Built-in job handlers:
  - `nightly_maintenance`: Runs the steps of its pipeline, see 3.5.2. By default it removes what the retention settings say, and proposes one page of highlights from what is new in the newest daily notes, with repeated lines left out.
  - `retrieval_eval` (`packages/core/src/scheduler/retrievalEval.ts`): Asks the search of the active memory questions whose right page is known, and computes Top-1, Top-3 and Hit@5. The questions are in `retrieval_questions`, with the page, the hash of its text and where it came last. They stay the same from run to run. Those of saved cases that have to cite a page are always asked. `scheduler.questionModel` names the model that writes up to 12 more: it gets the text of one random page per request, without front matter, and every third question is asked for in another language. It is empty until the user picks one, no page goes to it twice, and budget, private mode, *Keep Home chats on this computer* and incognito hold. A question whose page has changed or is gone leaves the count: one of a saved case until the case is saved again, and one that a model wrote for good. The score says how many questions it is made of, and the list in the app which ones failed. Without a question, there is no score.
  - Both evals only read in the memory, so they also run with one that is read-only, such as a connected Agent Memory Forest.
  - `answer_eval`: Checks whether an answer cites stored evidence, and that untrusted sources cannot write. Solum Local puts these answers together, so no model and none of the user's rules are tested. After that it asks the user's saved cases again (`packages/core/src/models/answerEvalCases.ts`). The daemon answers them with `answerQuestion`, the function that answers on Home, so the model searches with the same tools and limits. There is no conversation, so nothing can be saved, proposed or done, and there is no web search and no question for the location. A case comes from an answer that was rated in a chat, keeps its own copy of the question, and says what a right answer must do: cite given memory pages and records, say that it does not know, or hold the numbers and most words of a given answer. These are plain rules, and no other model judges. The question goes to the model that the user picked for that case, on each run, within the budget, and is in the list of what was sent as a saved case. Solum Local cannot answer as Home does, so a case that is set to it has no answer. A question asked for this computer only never goes anywhere else. The last 20 results of each case are kept; a failed case does not fail the job, and is a notice of its own.
  - `brief` (`packages/core/src/scheduler/brief.ts`): Finds what the day has: events of today, open tasks up to three days ahead and overdue ones, proposals and questions that wait, jobs and tasks that ended, and what a calendar, an agent or an import has brought since the last brief. Days are those of the job's zone. `brief_items` keeps what each brief has told, as the state that it was in, so the same is told again only when that is another one, and what the user has dropped never is. The texts are not stored: `GET /api/brief` works the lines out of the data again, so what is done, decided or deleted since is gone from it. A run whose time was on an earlier day does nothing. The notice of the day is `brief:<day>`. With `scheduler.briefModel` set, a model gets the titles, times, places and kinds of the lines, without those with excluded words or secrets, and its sentences are kept with the run (`metrics.overview`). A restore keeps that model only when both workspaces name the same.

### 3.5.1 Notices (`packages/core/src/notices.ts`)
- A Task that ended in the background within the last week (finished, not succeeded, or cut off, but not one that the user cancelled), a failed job, jobs that did not run on time (one notice for all that the same thing held up, for a week or until their next run, and none when only an earlier job was in the way), an eval below the user's mark, a memory page that waits for approval, the budget at its warning mark or limit, and a limit of a model that its program reported at the user's mark (`models.limitWarningPct`) or as reached. After a stop that was not a clean one, one notice names what it has cut off ([recovery](recovery.md)), and a run that it names is no second notice. They are worked out from the last runs, the proposals, the budget and those reports each time, so nothing has to be written when something happens, one thing is one notice, and it goes away when it is over.
- `notices_seen` holds only the ids that the user has seen. One is forgotten 90 days after Solum looked and it was not there. What could not be looked at, such as a memory that is away, is not over. While the scheduler is paused, jobs are no notice. The user's own proposals never are. Every memory is asked, also those that are not in use, and one that does not answer is named as not looked at.
- A failed job is one notice for each outage (`packages/core/src/scheduler/outages.ts`): the job and the cause, from the first run that failed for it. The cause is what kind of failure it was and what it was about ("Claude is signed out"), without times and numbers. It is worked out from the runs, so the id is that of the first one, further runs only raise the count, and seen stays seen. One good run does not end it, and the job has to work for three hours from its first good run to its last one before the same cause is news again. Jobs that fail for the same cause at that time are one notice. A run that failed for two causes is a part of two. A score below the mark goes by the same rule, for each job alone. A run that the user has stopped says nothing.
- A connection that has stopped is one notice for each outage (`packages/core/src/connectors/outages.ts`, #721): messengers, calendars with their task lists and what is written back, Google, and MCP servers with a sign-in. A refused sign-in is told at once. No answer, or none of use, is told after two hours in which tries failed; time in which the computer slept or solumd was closed counts only up to when the next try was due. `connection_outages` keeps the id, the kind of reason and the start, without an address, a name or a word of an error, so a restart changes nothing. It ends by itself when the connection works again, is switched off or is removed. The same reason within three hours after it worked by itself keeps its id, so who has seen it is not told again, but the two hours begin anew. Every connector has a line in `WATCHED`, or its reason in `NOT_WATCHED`, and a test fails otherwise. Apple Notes, Contacts and Mail are asked only on a press, so they are not watched. The notice leads to the card under Connections.
- While a calendar or a task list has stopped, One DB and Today on the first screen say when it was read last. The models of the search, Home, the captions and saved jobs, agents over MCP (`db_query`, `db_search`, `db_get_record`) and paired devices get that time as `lastRead` with each of its records, and models and agents are asked to say so.
- A warning about a limit is one for each window, known by its reset time. Without one there is no warning, because nobody can tell one window from the next.
- The app asks once a minute and shows a bell with a count, and a small message for what came up while it is open. The installed Tauri desktop app can also show a generic operating-system notification when new notices arrive while Solum is open: it is off by default, enabled per device in Settings → General (never through the workspace database, backups or an agent's settings API), and the OS sees only a fixed message in the app's language from `apps/desktop/src-tauri/src/lib.rs`, never a notice's job, memory path, author, cost or summary. The OS also gets a number, which comes back with a click. By that the window knows which notices the notification was for: it comes to the front and opens the one it was about, or the list when there were several, when it is over, or after a restart of the window. The notification still carries no notice content. Browser-only mode has no system-notification switch.
- In the installed app, the icon in the Dock shows how many notices nobody has seen yet, and only that number. Linux desktops that take numbers from apps show it too; the taskbar of Windows takes no number from an app, so a dot stands there instead. solumd counts (`packages/daemon/src/waitingNotices.ts`) with every list that it works out for the bell, and looks by itself after a minute or when the next task is due, so the two say the same and the number stays right while the window is closed. While solumd is away, the last number stays. **Settings → General → New notices on the app icon** switches it off.

### 3.5.1.1 What is due (`packages/core/src/reminders/due.ts`)
- `planDue` decides, from the open tasks and events, the settings, a moment and a zone. It has no clock of its own, and there is no timer in solumd and no job in the scheduler for it: each look for notices asks what has come due by now, and `nextAt` in the answer tells the app when to look next, at most a minute later. No model is asked.
- A task with a time is told at that time, or `general.dueTaskLeadMin` minutes before. An event is told `general.dueEventLeadMin` minutes before (10 by default). A day without a time is told at `general.dueDayHour` (9 by default) of that day where the computer is. A time is a moment, so another zone moves nothing. A day is told in the morning of the place where somebody is. When the clocks change, nine stays nine. An event or a task that has alarms in its calendar or list, or one that was chosen in its form (the property `alarms`, #143, #144), is told at the last of them that is still ahead, and once.
- `due_told` holds a record together with the date that was told, so nothing is told twice, also after a restart or when the lead is changed. Another date is another thing to tell. The rows go with the record. The table stays on this computer: it is in a backup, not in an export and not in the sync between devices, so two computers each tell once.
- What comes due at one look is one message. What is found more than five minutes late was missed, by sleep or because Solum was closed, and everything missed is one message, too. Events that can still be reached are a message of their own beside it. An event that is over is not told any more, a task is.
- Silent: done, archived, in the trash, an example, an event that the user has declined (`PARTSTAT=DECLINED` at the guest whose address is the name at the server), cancelled or moved before, and a date that had passed already when somebody gave the record that date, opened it again or took it out of the trash. When only the time ahead had passed, it is told at its own time.
- `due_sources` says for what Solum tells and from when on. Solum's own records are one entry. Each connected calendar, subscription and task list has a switch under Connections, off at first, because most of them ring by themselves. An event or a task that was made in Solum and goes to such a calendar stays Solum's own, so it can ring in both. Switched on, nothing from before is made up for. After a restore it begins at that moment.
- A message stays behind the bell for a week, while something in it is still open. While Solum is incognito it has no titles. The operating system gets the same fixed text as for every other notice. A window asks `POST /api/notices/claim` before it shows one as it comes, so it is shown by one window, once.
- Not here: buttons for *Done* or *Tomorrow* in a notice (notices have no actions, so it leads to the record, where both are), messengers, a time of its own for one task, and the way to a place. While no window of Solum is open, nothing is shown, and the next start says what was missed.

### 3.5.2 Steps of the nightly run (`steps.ts`, `pipeline.ts`)
- `STEPS` in `steps.ts` has one definition for each kind of step: its texts, what it reads and writes, whether it uses a model, whether it can be there twice, what it needs, which of its metrics a person sees, and its code. The app describes a step by nothing else (`catalog`). A new kind is one entry there, with its texts in `STEP_TEXTS` and the catalogs. The job for an eval or a backup runs the same code as the step.
- `scheduler_pipelines` holds the order. A workspace from before gets the default, which does what the job did: `old_captures`, `old_sound`, `old_trash`, `collect_notes`, `leave_out_repeats`, `propose_highlights`. The job itself, its schedule and its history are not touched.
- `GET /api/scheduler/:id/pipeline` has the steps with a `version`. `PUT` takes all steps with the version that was shown, and `POST …/pipeline/reset` brings back the default. An older version gets 409. A step that works with what another one reads is refused before it, or without it.
- A run is written down when it begins, also one of a job without steps, with the steps as they are then, in `scheduler_open_runs` and `scheduler_run_steps`. A change counts from the next run on. When Solum ends in the middle, the next start or check of the job ends that run by what is known: which steps were done, which one was cut off, and which never began. It is a failed run then, and is not repeated.
- After a restore, `restoredPipelines` leaves a step on only if the workspace from before had the same one on and its settings let it reach at least as far (`reachesFurther`). A new kind of step that sends, spends or deletes by a setting has to be compared there. The version goes above both, so an editor from before is stale.
- `POST /api/scheduler/:id/stop` ends a run after the steps that are at work, or in the middle of a prompt. That is no failure.
- **Which step waits for which** (`lanes.ts`). `PLACES` says what each kind reads and changes. A step waits only for an earlier one of the list that is at the same place, when one of the two changes it (`waitsFor`, kept with the run in `scheduler_run_steps.waits_for`). All others begin at once, by `planQueue`, which the workers of a Task go by too. So these stay one after another, and why:
  - Removing captures, shrinking their pictures and emptying the trash: they delete or rewrite the same rows and files. The sound of meetings and the trash for the same reason.
  - The daily record, the filing and the upkeep of a forest, with its check: filing reads the days that the daily record has just written, upkeep the pages of both, and all three write the same pages. The forest has one lock besides.
  - Collecting, leaving out repeats and proposing highlights: each works with what the one before it has brought.
  - A backup waits for what is above it and is part of it (captures, meetings, proposals), and what is removed below it waits for the backup. It waits for no prompt, eval or pass, so the answer of a prompt that is still at work is not in it.
  - An eval waits for the passes only when the memory in use is that forest.
- **A failure** holds only what waits for that step, and not even that when the step says that the others go on, or when what waits only reads or copies: a backup is also made after a failed cleanup. `onFailure: "stop"` ended the whole run before 31 December 2026.
- **How many at one time.** Work of Solum itself has four places. Programs of models have `programsAtOnce()` for the whole computer: two below 12 GB of memory, else four, with Tasks and the nightly run counted together from the database, and at most two of them for a night. A model of Ollama counts, and there is one at a time. A Task and the night may always have one each, so that neither waits for the other for good.
- **Out of date.** When the memory or its notes changed after "Collect daily notes", the highlights read them again, once. An answer eval of stored pages is measured again, once. A job of the user whose sources changed before the request went out reads them again and asks once more (`isOutdated`); nothing had gone out then. A pass takes in what others have changed (3.5.3). The run says so.
- **Another model.** A prompt with Auto or Quota goes on in the user's list after a limit or a failure that is certain, by the same rules as a message (`runRouted`), and never after an outcome that is not certain. The run names who failed and why (`switched`). A prompt for one picked model, and a pass in a forest, whose yes is to exactly one model, ask nobody else.
- Each step checks for itself, right before it works, that the memory is in reach and that Solum keeps it. Highlights are proposed only in the memory that the notes are from, also when another one was chosen meanwhile: then the notes of that one are read. A line is proposed once, by what it says and not by its page: `highlight_lines` keeps the hash of each one, whatever the user has decided, and what stands on a page already is left out. At most one page of them waits. New lines go into a new proposal that takes its place (`replaces`), so that a yes to the older one counts for nothing. Imported captures and the first page that Solum writes itself are no notes of the user. A step that does the same as a job does not run at the same time as that job.
- `GET /api/scheduler/:id/runs/:run` has the log of each step. The answer to a prompt is only there: no list of runs has it, and no agent gets it over MCP.

### 3.5.3 Passes in a forest (`memory/forestPasses.ts`)
- `forest_daily`, `forest_filing` and `forest_upkeep` are kinds of steps with `pass: { modelId, yes }`. `yes` is a hash that `GET /api/forest/passes` gives for what the app shows, and `yesTo` works it out again each time. `POST /api/forest/keeper/preview` and `/keeper` make Solum the one who keeps the forest, with `takeOver` for the agent that did until then.
- `ForestPasses.pass` copies the forest under its lock (`forestCopy.ts`, `forestLock.ts`), takes `forest check` and a baseline of `forest lint`, lets the model work (`letWork`), compares, and puts the difference in place (`ForestUndo.put`). A pass whose input is the same as the last time asks nobody.
- The daily record and the filing go by days (`forestDays.ts`): those whose raw turns, or whose page, are not what they were when they were finished, the oldest first, and for the daily record without those that the page of the day already names whole. The model gets up to seven of them for one request, and calls the tool `done` after each. Each part is judged and put in place by itself before the next one begins, so a night that ends early keeps its parts. What ran out before `done` was called goes back (`PassCopy.backToWhole`), and the next night goes on from there. `memory.forestPassSeen` holds the finished days. A pass that comes to its limit with nothing finished two nights in a row is a failed step.
- What others have changed meanwhile is taken into the copy (`PassCopy.takeIn`) and judged again. Only a page that both have changed, or one that makes something worse, stays out, and its day stays open.
- `ForestTools` in `forestTools.ts` has the tools, and `serveTools` offers them over MCP. `ModelRequest.tools` gives the server to the program of a model. For another program, add its `tools` in `CLI_PROVIDERS` after checking in its documentation that everything else can be switched off, with `stray` to see that it is.
- `ForestUndo` writes a journal in `<workspace>/forest/undo` before the first change. `recover` takes it back: solumd calls it before it looks at the last run, and each pass before it begins. The end of the step is written down while the journal still stands, so a step never says "done" for pages that went back. What would be in no other place after that goes to `<workspace>/forest/kept`, and `GET /api/forest` names that folder.
- The tests use stand-ins from `packages/core/fixtures`, which do with made-up files what `forest`, `claude` and `codex` do.

### 3.6 Reprise Absorption (`packages/core/src/reprise/`)
- `migrateRepriseDatabase(sourcePath, oneDb, memoryHub, ingestFilter)`: Reads existing Reprise SQLite or JSONL capture exports, applies `excludeApps` filtering, tags provenance as `ocr`, and imports into One-DB + active memory search index.
- `RepriseCaptureController`: Clean interface + config for built-in OS screen/audio capture (staged native daemon hook; no separate Reprise app required).

### 3.7 MCP Server (`packages/daemon/src/mcp.ts`)
- JSON-RPC 2.0 over HTTP (`POST /mcp`) and stdio (`solum-mcp`).
- Exposes Solum's memory contract, One-DB queries/writes, and scheduler status to Grok Bot, Claude Code, Codex, Cursor, and local models.
- All mutating MCP calls pass through the Provenance Execution Gate.

### 3.8 External Agent Services & Channels (`packages/core/src/adapters/`)
- Channels: `ChannelRuntime` answers in one confirmed chat of a messenger. `BlueBubbles` (iMessage), `Telegram` and `Slack` (Socket Mode) are its `ChannelConnector`s; see `docs/channels.md`.
- Agent Services:
  - `GrokBotAdapter`: Auto-generates MCP server connection config for Grok Bot + optional Tailscale SSH VM bridge config.
  - `MetaMuseAdapter`: Personal AI agent bridge interface.
  - `PickleAdapter`: Phone/errands AI agent adapter (explicitly gated by `user_direct` provenance).
  - `GenericAgentServiceAdapter`: Standard MCP / HTTP webhook / CLI agent connector.

## 4. Tech Stack Justification
- **Tauri v2** (`apps/desktop/src-tauri`): Native OS WebView, tiny binary footprint, Rust capability security model.
- **React 19 + TypeScript + Vite + Tailwind CSS**: Fast iteration for Notion-like views, drag-and-drop, and live dashboards; also runs standalone in browser mode (`pnpm dev`) for zero-friction cross-platform development and CI screenshots.
- **Node 24 built-in `node:sqlite`**: Zero native compilation issues, full SQLite WAL performance, local single-file portability.
