# Agent-history Memory Forest bootstrap (#622)

Existing histories of agents on this computer become pages of the memory. The code is `packages/core/src/agentHistory/`,
`packages/daemon/src/agentHistory.ts` and `EarlierConversations.tsx`. There is **no call to the chat import destination**
(`Conversations`, `previewChats`, `importChats`): prior agent chats stay evidence in staging and in the memory, never turns
of Main.

There are two destinations. **From histories to pages**, at the end, is what the app offers: Solum's own memory. The import
into the raw lane of an Agent Memory Forest (4. below) is built and has no screen.

## What it does

1. **Detection** (`detectAgentHistorySources`) finds what is on this computer without reading a record:
   - **Claude Code** — `~/.claude/projects` (`CLAUDE_CONFIG_DIR` moves the root), one `.jsonl` transcript per session
     and the subagent files under it.
   - **Codex** — `$CODEX_HOME/sessions` and `archived_sessions` (`~/.codex` by default), `rollout-*.jsonl` files.
   - **Export** — a ChatGPT or Claude export file, folder or zip that the user chooses, read with the parser of #186
     (`readExportedChats`) without the chat import destination.
   - **Not read yet** — Gemini CLI, Grok CLI, OpenCode and Cursor are listed as `unsupported` only when their history
     folder exists; their contents are never opened. A folder that cannot be read is `denied`; a missing one `missing`.
   Dates in detection are approximate (first timestamp in the file to its last change); the preview has the exact range.
2. **Read** (`scanLocal`, `scanExport`) turns the chosen sources into raw records: original timestamp (UTC ISO),
   provider, session, role (`owner` / `agent` / `tool`), text, and a safe locator (`<provider>:<file from the root>:<line>`
   or the export chat and turn — never a home folder). Harness text, sidechains/subagents, thinking and reasoning are
   left out by the format itself; records flagged private/incognito/no-share are counted and kept out. Tool calls and
   tool output are kept as `tool` **data**: they are never run, never described as something the owner said, and never
   handed over as speech.
3. **Preview** (`previewAgentHistory`) replans from the sources and returns counts and a **receipt**. It writes nothing.
   The receipt hashes the workspace, the destination Forest identity (`dir`, real path, agent, hash of
   `.forest/setup/<agent>.json`), the normalized scope (dates, `excludeSessions`, `excludeTerms`), each source's content
   hash (the bytes of its files, or the canonical export chats) and every approved record's stable ID and scoped content
   digest (role + original time + redacted text). Deduplication is by stable source+message ID and by that digest,
   within the plan and against the ledger of what was handed over before in this workspace.
4. **Import** (`importAgentHistory`) replans **once** before the first write. A different source (append or edit), scope
   or Forest gives a different receipt: `StaleAgentHistoryError`, nothing staged, nothing handed over. With the same
   receipt the approved batch is frozen in one transaction (`agent_history_records`), and handed to the Memory Forest's
   raw intake lane in batches (`forest intake --from=jsonl --as=<agent> --transcript=… --once --root=… --json`, the
   same handover the chats use), each batch a checkpoint.
   - **Resume**: after the batch is frozen, a call with the same receipt reads **only** the frozen batch. History that
     arrived meanwhile is not staged, not handed over, and does not make the resume stale. A failed intake or a
     stopped call leaves the batch pending and the next call retries the same batch (the lines keep the record ID, so
     the Forest does not take one twice). The handover file is `0600` under `<workspace>/forest` and removed afterwards.
   - The destination forest is verified again before every handover; one set up anew in the meantime receives nothing.
   - Incognito refuses the import, and each batch is checked again before its checkpoint is written.
5. **Result** (`AgentHistoryImportResult`) reports staged, resumed, handed, total, remaining and done. The preview
   counts report records (owner/agent/data), sessions, excluded, private, leftOut, duplicates, malformed, unreadable and
   redacted.

## Redaction and exclusions

`removeSecrets` masks credentials in every record **before** anything is persisted, hashed or handed over (the scoped
digest is taken over the redacted text). Out-of-range records, excluded sessions (`provider:sessionId` or the bare ID),
excluded terms (case-insensitive) and records the source flagged private never reach staging or the handover payload.
No source is ever written to; the tests compare a snapshot of the fixture files before and after.

## Staging tables (this computer's work)

| Table | What it holds |
| --- | --- |
| `agent_history_imports` | one frozen batch per receipt: scope, Forest identity, state and checkpoint (`handed` of `total`) |
| `agent_history_records` | the frozen batch: position, stable ID, provider, session, time, role, redacted text, locator, scoped digest, redactions, folder, `handed_at` |
| `agent_history_imported` | ledger of what was handed over: stable ID, digest, receipt, time |

| `agent_history_runs` | one run of pages: state, memory, model, and for each page how far it is, what was found and its proposal |

They are in `LEFT_TABLES` (never exported), `NOT_SYNCED` (never sent to another device) and `RESTORED.tables` as `now`
(a restore leaves this computer's staging as it is). The schema is created by `AGENT_HISTORY_SCHEMA` in
`agentHistory/store.ts`, executed by `OneDb`.

## From histories to pages

1. **Look.** Nothing is looked for before the button. Detection reads names, sizes and the first date of each file.
2. **Choose and preview.** The user ticks the histories, picks how far back, and names words to leave out. The words from
   Privacy that keep notifications out count as well. The preview (step 3 above) has the memory in use as its destination.
   There, tool calls and tool output are only counted and never kept. What was said in the home folder of another user of this
   computer (`/Users/<other>`, `/home/<other>`, `C:\Users\<other>`) is always left out and counted. Each folder that was worked in
   is listed and can be left out, which needs a new preview.
3. **Start.** The receipt covers the histories, the choice and the memory. The batch is frozen as described above. There is only
   ever one unfinished run.
4. **Pages.** One page for each folder, `earlier-work/<folder>.md`, with a number when that name is taken.
   - *Without a model*: the days, the program, the number of messages, and the first words of each conversation.
   - *With the model that the user picked*: it gets what was said, about 24,000 characters at a time (of one message the first
     4,000), with a number for each conversation and day. It answers with items (decision, preference, fact, open, done) and
     the numbers behind them. An item without a number that it was given is left out, and the page says how many. The items stand
     in the order of their days, so an earlier line stays beside the one that changed it. Each request is in the log of what was sent.
5. **Review.** Each page is a normal proposal (`provenance: file`, evidence: the places in the histories) and waits in Memory. No
   page is written by this code.
6. **Stop, crash, restart.** Progress is written down after each request and each page. solumd goes on by itself only with a run
   that was at work when it ended. A stop of the user and a failure wait for the user, who can then name another model. A request
   that was cut off can go out again. A proposal that was made just before a crash is found by its evidence and not made twice.
7. **Other memory, incognito.** The run goes on only while the memory that the user saw is in use. In incognito it stops.
8. **Take back.** Pending proposals are rejected, approved pages are undone by the memory's own undo, and the staged
   conversations and the ledger are deleted, so the same histories can come in again. A page that was changed since, or whose earlier version was removed for good, stays and is
   named. As with any change, the memory keeps its own history of revisions and rejected proposals.

## What is not there yet

- Projects are pages, not project records, and no task is made from what was still open (#187, #486).
- A connected Agent Memory Forest is read-only in Solum, so no page can be proposed there. The app says so.
- No catch-up by itself with what comes later. Another look brings in only what is new, as further pages.
- Solum finds passwords and keys by their form and can miss one. The app says so beside the preview.
- No real user logs in the repository tests: fixtures only.
