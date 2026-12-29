# Crash recovery and safe mode

What Solum keeps when it stops unexpectedly, how a crash is noticed at the next start, and how to start without extensions and scheduled jobs (#190).

## What is already safe without doing anything

- **Recordings** write their audio to a file from the first seconds, and the next start (or the next recording) finishes one that nobody is making any more; a record of a meeting that was recorded always stays.
- **Restores** keep a small state file and go on from where they stopped at the next start (`docs/backups.md`).
- **Chat drafts** are kept by the app on this computer, one for each workspace, until the message is sent.
- **Records, chats and settings** live in One DB (SQLite with WAL), so a crash keeps what was committed.

## A damaged database

At every start, solumd checks One DB. How it finds damage, sets the files aside and picks a backup is in [backups](backups.md#if-the-database-is-damaged-at-start). This is what the app shows of it (#240).

**While solumd waits for a choice**, a screen stands in for the app. It says why Solum has not decided alone, where the damaged files are and when they were last written, and lists the backups in the folder with date, size and what is known to be in them. When Solum knows for sure which workspace this is, a backup of another one is marked. There are two choices, and each says what it does and what is missing afterwards before it asks for its own yes:

- **Restore a backup**, with its passphrase if it is encrypted. Solum checks every file first. What is damaged or was changed is refused, and nothing has happened then.
- **Start with an empty workspace.** The damaged database, the backups, and the files and memory pages in the workspace folder stay.

After the yes, solumd opens the workspace in the same process and the app goes on. When the backup could not be put in place, such as when its copy in the workspace has gone bad, the screen says why and offers to try again or to cancel. If another window has chosen meanwhile, this one opens the app and its own question does nothing. "Look again" is for a disk that was connected late.

**After solumd has recovered by itself**, or the user has chosen the empty workspace, a notice stays at the top of the app until "Got it": which backup it was, what is missing since, where the damaged files and the files from before are, and what is off now. A normal restore neither brings back a notice from the backup nor removes one of this workspace.

What Solum cannot do or know:

- It gets nothing out of the damaged database. SQLite's own [`.recover`](https://www.sqlite.org/recovery.html) may still read parts of the copy in `damaged-…/`.
- It cannot read what was switched off since the backup, so that may be on again. The question and the notice both say so.
- "Up to" is the time that the disk has for the damaged files. If the damage itself was written later than your last change, it is later too.

## Safe mode

Safe mode starts Solum without the things that run on their own:

- **memory plugins** do not load; their files and settings stay where they are, and a plugin that was the active memory system stands in as unavailable, so the built-in memories still work. A plugin that was already loaded when safe mode is turned on is gated at once: every call goes to an empty stand-in instead of its code, while it stays registered and selected, so turning safe mode off brings the same plugin back without loading it again;
- **scheduled jobs** do not run by themselves (`nextRuns` is empty and nothing is due). A job the user runs now from the Scheduler still runs. The time that passed while safe mode was on is caught up once — only the latest missed time of each job — when safe mode is turned off, as after a pause. While a pass over due jobs is running, safe mode is checked again before each job is claimed, so turning it on halfway starts no further job and does not claim its slot.

Everything else works as usual: chats, One DB, built-in memory systems, connectors, MCP.

Safe mode is on while either is true:

- the variable `SOLUM_SAFE_MODE` is `1`, `true`, `yes` or `on` (case-insensitive) for the process, or
- the file `<workspace>/recovery/safe-mode.json` exists (mode 600, the folder mode 700). A damaged or empty file still turns safe mode on.

The file is what the app's **Start in safe mode** writes before it restarts the daemon, and what `PUT /api/recovery/safe-mode` writes:

```http
PUT /api/recovery/safe-mode
{ "on": true }
```

Turning it off is `{ "on": false }` (or removing the file / unsetting the variable). The file stays until it is taken away; a clean stop does not remove it.

A plugin's own timers that started before safe mode was turned on cannot be stopped from outside the plugin. When safe mode is on and a plugin's code was loaded in this process, the recovery status therefore also says `restartRequired: true`: the app can show that a controlled restart is pending instead of showing safe mode as fully in effect. After a restart with safe mode on, no plugin loads and `restartRequired` is false.

## An unclean stop and the local crash log

While a daemon owns a workspace (`acquireDaemonWorkspace`), it writes a marker `<workspace>/recovery/run.json`:

```json
{ "pid": 12345, "startedAt": "2026-12-29T03:00:00.000Z", "safeMode": false, "uncleanShutdown": false }
```

- A **clean exit** (exit code 0) removes the marker, also when nobody calls the release function (the process exit hook does it).
- A **kill** (`SIGKILL`), a crash or a failed start (any other exit code) leaves the marker.
- At the next start, a marker that is still there means the previous run did not shut down cleanly. The new run:
  - adds one `unclean_stop` entry to `<workspace>/recovery/crashes.jsonl`,
  - writes `"uncleanShutdown": true` into its own marker, so the status says so for the whole run,
  - returns that in `beginRun`.

The local crash log keeps at most the last 20 entries, one JSON object a line:

```json
{ "at": "2026-12-29T03:10:00.000Z", "kind": "unclean_stop", "pid": 12345, "startedAt": "2026-12-29T03:00:00.000Z", "safeMode": false }
```

It holds only a time, the kind, and the process id, start time and safe-mode flag of the run that did not end — nothing the user wrote or named, no file path, no error text. A damaged line is skipped when it is read, and times must be bounded ISO strings (`2026-12-29T03:00:00.000Z`): a line whose time is not one is skipped, and a marker whose start time is not one (or a marker or safe-mode file larger than 16 KiB) counts as damaged, so nothing from it is copied into the crash log. Only the last 64 KiB of the crash log is read. Solum sends the log nowhere; the app shows it and the user chooses whether to share it (#170).

## API

- `GET /api/recovery` → `{ recovery: { safeMode: { on, source?, requestedAt? }, running, uncleanShutdown, crashes, restartRequired } }`.
  `running` is true when the marker belongs to a process that is alive; `uncleanShutdown` is true when the last run left its marker behind or the current run started after such a run; `restartRequired` is true while safe mode is on and plugin code loaded in this process before (see above).
- `PUT /api/recovery/safe-mode` with `{ on: boolean }` → turns safe mode on or off for the file above and returns the new recovery status. Audited as `settings_change` (`safe mode on` / `safe mode off`).
- `POST /api/recovery/go-on` → `{ open }`, only while solumd waits for a choice about a damaged database, and only after one was made. Opens the workspace as a start would. `open` is false when the chosen backup could not be put in place, and `GET /api/backups` then says why. It needs the header `X-Solum-Request: 1`. While it runs, every other request gets 503. Before a choice it is refused with 409, and so is `POST /api/recovery/continue-empty` while a backup is ready to be put in place.
- `POST /api/recovery/seen` with `{ at }`, the time of the recovery that was shown → that recovery with `seenAt`. Another time than the one of now is refused with 409.
- `DELETE /api/recovery/crashes` → empties the local crash log and returns the new recovery status.

## Files

Everything is in `<workspace>/recovery/` (folder 700, files 600 where the drive has modes) and is written in one step (temporary file and rename), so a crash leaves the old file or the new one. These files are not in a backup (`docs/backups.md`).

| File | Holds |
| --- | --- |
| `safe-mode.json` | `{ requestedAt }` while safe mode is on from the file |
| `run.json` | the marker of the running daemon, or of the last run that did not clean up |
| `crashes.jsonl` | the local crash log, up to the last 20 entries |

## Still open in #190

- Keeping partial model answers that were streaming when the app stopped (the answers of Claude, Codex and Ollama are requested whole today).
- The notice in the app after an unclean stop, with Recover, Discard, Start in safe mode and View log; the app's **Reopen last session** setting.
- Extensions other than memory plugins (for example MCP servers) do not change in safe mode yet.
