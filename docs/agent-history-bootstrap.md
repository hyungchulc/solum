# Agent-history Memory Forest bootstrap (#622)

This is the core slice of the first-run bootstrap from existing local/authorized agent histories into a Memory Forest.
It is `packages/core/src/agentHistory/` and nothing else: no UI, no daemon route, no locale catalog, and **no call to
the chat import destination** (`Conversations`, `previewChats`, `importChats`). Prior agent chats stay evidence in
staging and in the Forest, never turns of Main.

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
| `agent_history_records` | the frozen batch: position, stable ID, provider, session, time, role, redacted text, locator, scoped digest, redactions, `handed_at` |
| `agent_history_imported` | ledger of what was handed over: stable ID, digest, receipt, time |

They are in `LEFT_TABLES` (never exported), `NOT_SYNCED` (never sent to another device) and `RESTORED.tables` as `now`
(a restore leaves this computer's staging as it is). The schema is created by `AGENT_HISTORY_SCHEMA` in
`agentHistory/store.ts`, executed by `OneDb`.

## What this slice does not do

- No onboarding screen, daemon route or localized texts (new error messages are plain English until the UI slice adds
  their keys to the catalogs).
- No Forest processing pass (ISTM → Daily → STM/MTM/LTM/XLTM), no project recovery, no incremental catch-up; the
  handover ends in the Forest's raw intake lane, which is what the Forest pipeline files afterwards.
- No real user logs in the repository tests: fixtures only.
