# Crash recovery and safe mode

What Solum keeps when it stops unexpectedly, how a crash is noticed at the next start, what the app says about it, and how to start without plugins and scheduled jobs (#190, #724).

## What is already safe without doing anything

- **Recordings** write their audio to a file from the first seconds, and the next start (or the next recording) finishes one that nobody is making any more; a record of a meeting that was recorded always stays.
- **Restores** keep a small state file and go on from where they stopped at the next start (`docs/backups.md`).
- **Chat drafts** are kept by the app on this computer, one for each workspace, until the message is sent.
- **An answer that was being written** on Home is written down about every three seconds, a very long one less often, so a crash costs the last few seconds of it. After the start it stands below its message once, as not complete. Nothing is asked again by itself. The same message again takes its place, and anything else puts it into the conversation, marked as not complete (`conversation_turns.unfinished`). While Solum is incognito nothing of an answer is written down, see `docs/decisions.md`.
- **Messages that wait on Home**, because they were sent during an answer, are rows of One DB. After a crash they are all there, held, and go out when you say so. One that had gone out is not sent again. One that waits for a connection, because you chose that in Settings → Models, goes on waiting and goes out once by itself. When Solum stopped during a try, that message may have arrived, so it is not sent again, and what was behind it is held.
- **Records, chats and settings** live in One DB (SQLite with WAL), so a crash keeps what was committed.

## When the disk is full

solumd asks how much is free on the disk of the workspace once a minute, and every 10 seconds while there is little (#750). That is one call to the system (`statfs`) and reads no file. The code is in `packages/core/src/db/diskSpace.ts`.

| Free | What happens |
| --- | --- |
| Below 10 GB, or below 5 % of the disk when that is less, but at least 4 GB | One notice, with what Solum uses by kind and a way to Settings → Advanced. It goes away at 1 GB more. |
| Below 2 GB | Solum stops what can wait: captures, new recordings, scheduled backups, the sync from Reprise, and vectors for search by meaning. Chats, notes, and what the nightly run removes go on, but for what comes after a backup in its list, because that backup was not made. It starts again by itself at 3 GB. |
| Below 300 MB | A recording that is running ends too. |

- **A recording that is running** goes on below 2 GB, because nobody can say a meeting again and an hour of it takes about 115 MB. The bar of the recording says so. Below 300 MB, solumd ends it while there is still room to make the file whole. What was recorded until then is kept as usual.
- **Scheduled work** keeps its time open and is caught up once when there is room. The run says that the disk was almost full. A backup that is being made by the schedule is thrown away when it gets that far.
- **What you start by hand** is refused with both numbers. A backup or restore is refused only when it does not fit itself, so a backup onto another disk works also then.
- **The Timeline** names the time in which nothing was captured for this reason. The times are in the table `disk_space`. A restore ends a pause of the backup.
- **Setup health**, `solum doctor` and the setup part of a problem report have a row for it.
- **A disk that gives no number**, such as some network drives, stops nothing. A question that gets no answer is given up after 3 seconds and not asked again while it hangs.
- **A write that finds the disk full** leaves no half file, and SQLite takes the whole transaction back.
- macOS can free some space by itself that `statfs` does not count, so the Finder can show more than Solum.

## What the app says after a crash

The start after a stop that was not a clean one looks at what the run before had begun and not ended, before anything of that is settled, and tells it **once**:

- **Something was cut off:** a notice stands at the top of the app. It says about when Solum stopped, and names each piece of work with its way on. Nothing of it is sent or started again by itself. The notice is told in one run of Solum: until **Got it**, and not again at a later start. The bell keeps one entry for 30 days, and that opens the notice again.
- **Nothing was cut off:** only the bell has one quiet line, which leads to the crash log.
- **Two unclean stops within ten minutes of each other:** the app asks first of all whether to **Start in safe mode** or to **Start everything**. Until the answer, plugins and scheduled jobs are held back as in safe mode, already in the start that asks, so one that ends Solum at every start does not get to run before the question is seen. The yes stays until safe mode is switched off. A no counts until it stops like that again.

| What was cut off | How it is known | The way on |
| --- | --- | --- |
| A question in Home | its turn had begun, and no answer is kept | Home. The question is back in the message field, unless something else was written there meanwhile, and what there was of its answer stands below it |
| A Task | its start is noted, and no end | its record, with what each worker has returned and **Do it again** |
| A recording | it was not ended | Meetings. What was recorded until then is kept |
| An import (Reprise, chats, notes), or the reading of a Notion workspace for one | a file in `recovery/` that is there only while an import goes on | start it again. What is there already is not taken twice |
| A job of Solum, of a plugin or of your own | each run is written down when it begins | the Scheduler. It runs at its next time, or when you start it. One that was to run only once has to get a new time |

What was on its way to a calendar or a task list of a CalDAV account is not named. For a change or a deletion, nothing is written down that would tell for certain that it was cut off, and nothing of it is lost: the next [sync](calendar.md) reads the calendar first, and sends only what is still missing there, as after any other connection that broke. This is the one exception to "nothing is sent again", and only for calendars and lists that the user lets Solum write to. Downloads of models, an export of the data and a voice message that was not sent yet are not named either.

What an earlier stop has cut off is not named again, unless the next run stopped too before the app could tell it. After a restore nothing is named, because One DB is another one then.

A stop that somebody asked for is no crash: quitting the app, an update, a restart of the computer, `SIGTERM` or `SIGINT`. solumd notes that it was asked to end before it does anything else. When it takes too long and is ended by force, there is no entry in the crash log and no question about safe mode, and a notice only when that has cut something off.

**Reopen last session is left out on purpose.** The app opens with one Home, which has its conversation, its draft and a question that was cut off, and the view to open first is a setting. What else was on the screen is a click away, and after a crash it can be the very thing that made Solum stop.

## When the app is gone and solumd is not

The packaged app starts solumd as its child. solumd must not outlive it, whatever ended the app (#725):

- **solumd ends with its app.** The app keeps its end of solumd's standard input open for as long as it lives. A crash, **Force Quit**, `kill -9` or a power-off closes it, and solumd then ends as with `SIGTERM`, within about three seconds, or five while it is still starting. Only the app has that end, so no program that solumd has started can keep it open, and sleep, a closed window or a switch to another user do not touch it. The run still counts as cut off: solumd exits with 1, and its marker stays for the next start.
- **A new start waits** up to ten seconds for the lock of the workspace, because the old solumd may just be ending.
- **When the lock is still held**, the window says so, and since when that service has been running. It offers **End it and start Solum** only when the process is proved to be a solumd of this workspace that this app has started: the process number and the start time of the marker, the program file, the script, the account, and that its own app is gone. All of it is looked at again right before each signal: `SIGTERM`, and `SIGKILL` after six seconds. The window never sees a process number.
- **Anything else is never ended**, such as a solumd that you started in a terminal, `solum-mcp`, or another program that has the same number by now. A solumd that was started by hand does not look at who started it.

What can take longer: while SQLite checks or opens a large database, solumd does not hear anything until that is done.

## A start that takes long

While it starts, solumd says what it is doing: it waits for the lock, checks the copy of a restore, puts it in place, checks the database, looks for a sound backup, opens the database, the memory and the rest. The window shows that step, and for a restore the percentage and the number of files. The app gives up when nothing **new** has come for 25 seconds, not after a total (#726). A step that cannot say how far it is, because SQLite tells nothing until it is done, says beforehand how long it may be quiet: a minute, and a second more for each 5 MB of the database, at most half an hour. When a start is given up, the window names the step where it stopped.

A restore that waits can be called off in that window, also when solumd does not come up. See [Backup and restore](backups.md#restoring).

## Safe mode

Safe mode starts Solum without the things that run on their own:

- **memory plugins** do not load; their files and settings stay where they are, and a plugin that was the active memory system stands in as unavailable, so the built-in memories still work. A plugin that was already loaded when safe mode is turned on is gated at once: every call goes to an empty stand-in instead of its code, while it stays registered and selected, so turning safe mode off brings the same plugin back without loading it again;
- **app plugins** do not run, also not their jobs, add nothing to the app, and are killed when safe mode is turned on. They are on again after it;
- **scheduled jobs** do not run by themselves (`nextRuns` is empty and nothing is due). A job the user runs now from the Scheduler still runs. The time that passed while safe mode was on is caught up once — only the latest missed time of each job — when safe mode is turned off, as after a pause. While a pass over due jobs is running, safe mode is checked again before each job is claimed, so turning it on halfway starts no further job and does not claim its slot.

Everything else works as usual: chats, One DB, built-in memory systems, connectors. MCP servers do too, on purpose: each runs as a program of its own or at another address, only when something of yours needs it, so it cannot take solumd with it, and it has a switch in Connections.

It is switched on and off in **Settings → Advanced → Safe mode and crash log**, which also says what it leaves out.

Safe mode is on while one of these is true:

- the variable `SOLUM_SAFE_MODE` is `1`, `true`, `yes` or `on` (case-insensitive) for the process, or
- the file `<workspace>/recovery/safe-mode.json` exists (mode 600, the folder mode 700). A damaged or empty file still turns safe mode on, or
- the question after two unclean stops waits for its answer (`"asking": true` in `run.json`, and `source: "question"` in the status).

The file is what the switch in the settings and the app's **Start in safe mode** write, without a restart, with `PUT /api/recovery/safe-mode` writes:

```http
PUT /api/recovery/safe-mode
{ "on": true }
```

Turning it off is `{ "on": false }`, which also answers the question with a no (or removing the file / unsetting the variable). The file stays until it is taken away; a clean stop does not remove it.

A plugin's own timers that started before safe mode was turned on cannot be stopped from outside the plugin. When safe mode is on and a plugin's code was loaded in this process, the recovery status therefore also says `restartRequired: true`, and the settings ask to quit Solum and open it again. After a restart with safe mode on, no plugin loads and `restartRequired` is false.

## An unclean stop and the local crash log

While a daemon owns a workspace (`acquireDaemonWorkspace`), it writes a marker `<workspace>/recovery/run.json`:

```json
{ "pid": 12345, "startedAt": "2026-12-29T03:00:00.000Z", "safeMode": false, "uncleanShutdown": false }
```

- Its time is set anew every minute, so that the next start knows about when the run was there last.
- A **clean exit** (exit code 0) removes the marker, also when nobody calls the release function (the process exit hook does it).
- A run that is **asked to end** adds `"quit": true` to it first. A marker with that is no unclean stop.
- A **kill** (`SIGKILL`), a crash or a failed start (any other exit code) leaves the marker.
- At the next start, a marker that is still there means the previous run did not shut down cleanly. The new run:
  - adds one `unclean_stop` entry to `<workspace>/recovery/crashes.jsonl`,
  - writes `"uncleanShutdown": true` into its own marker, so the status says so for the whole run,
  - returns that in `beginRun`.

The local crash log keeps at most the last 20 entries, one JSON object a line:

```json
{ "at": "2026-12-29T03:10:00.000Z", "kind": "unclean_stop", "pid": 12345, "startedAt": "2026-12-29T03:00:00.000Z", "stoppedAt": "2026-12-29T03:07:12.000Z", "safeMode": false,
  "reason": { "kind": "TypeError", "place": "core/dist/db/oneDb.js:120:9", "version": "0.1.0" } }
```

It holds only times, the kind, the process id, start time and safe-mode flag of the run that did not end, and the error that ended it — nothing the user wrote or named, no path of this computer, no error text. `at` is when the next start found it, and `stoppedAt` the last moment at which the run is known to have been there. `reason` is missing after a kill or a power cut, which leave no time to note anything. A damaged line is skipped when it is read, and times must be bounded ISO strings (`2026-12-29T03:00:00.000Z`): a line whose time is not one is skipped, and a marker whose start time is not one (or a marker or safe-mode file larger than 16 KiB) counts as damaged, so nothing from it is copied into the crash log. Only the last 64 KiB of the crash log is read. Solum sends the log nowhere. **Settings → Advanced → Safe mode and crash log** shows it together with the log of errors, copies it and empties both. Whether to share it is up to the user (#170).

## The log of solumd's own errors

What solumd writes about an error goes to its output, and the packaged app keeps nothing of that. So solumd also keeps a small log in `<workspace>/recovery/errors.jsonl`: every error that it writes to its output with `console.error`, and the one that ends it, also an exception or a promise that nobody handled. Of each there is only

```json
{ "at": "2026-12-29T03:07:12.000Z", "kind": "Error", "code": "ENOENT", "place": "daemon/dist/app.js:812:11", "version": "0.1.0", "count": 3 }
```

- `kind` is the name of the error's class in the code, and `code` a fixed one of Node.js or the system. A class of a plugin is only `Error`.
- `place` is a file of Solum with its line and column. For code that is not Solum's, such as a plugin, it is only `outside`, because the path and the name of such a file can say something about the user. `node` and `unknown` stand for an error without a place of its own.
- `fatal` marks the one that ended solumd, and `from: "app"` one of the app's window.
- **Never the message**, because that can hold a title, a path or a key.

The last 50 different errors are kept, less than 32 KB. One that comes again is counted, and written once a minute at most. In an [incognito](incognito.md) session nothing is written. The error that ended solumd is in `last-error.json` as well, until the next start has taken it into the crash log. The packaged app reads that file for the window that says that Solum could not start. The problem report in Help has both logs as its part "Stops and errors", which can be left out like any other.

## API

- `GET /api/recovery` → `{ recovery: { safeMode: { on, source?, requestedAt? }, running, uncleanShutdown, crashes, errors, restartRequired, stop? } }`.
  `running` is true when the marker belongs to a process that is alive; `uncleanShutdown` is true when the last run left its marker behind or the current run started after such a run; `restartRequired` is true while safe mode is on and plugin code loaded in this process before (see above). `stop` is the last stop: `{ id, at, work, reason?, tell, closed }`, with the work by its names and ids, and `tell` while the app has to show it.
- `PUT /api/recovery/safe-mode` with `{ on: boolean }` → turns safe mode on or off for the file above and returns the new recovery status. Audited as `settings_change` (`safe mode on` / `safe mode off`).
- `PUT /api/recovery/stop` with `{ id, as: "told" | "closed" }` → notes that the app shows that stop, or that the user has closed it. Closed, it counts as seen behind the bell too.
- `POST /api/recovery/errors` with `{ kind, place }` → takes an error of the app's window into the log of errors, and returns `{ noted }`, which is false in an incognito session. `kind` is the name of an error's class (a capital first, letters and digits, at most 60). `place` is the name of a component or a file with its line and column (letters, digits, `.`, `-`, `_` and `$`, at most 80 before the numbers), without folders. Anything else, also another field, is refused with 400. It needs the header `X-Solum-Request: 1` (403 without it) and no workspace, because the window can fail before it knows one.
- `DELETE /api/recovery/crashes` → empties the crash log and the log of errors, and returns the new recovery status.

## Files

Everything is in `<workspace>/recovery/` (folder 700, files 600 where the drive has modes) and is written in one step (temporary file and rename), so a crash leaves the old file or the new one. These files are not in a backup (`docs/backups.md`).

| File | Holds |
| --- | --- |
| `safe-mode.json` | `{ requestedAt }` while safe mode is on from the file |
| `run.json` | the marker of the running daemon, or of the last run that did not clean up |
| `crashes.jsonl` | the local crash log, up to the last 20 entries |
| `errors.jsonl` | the log of errors, up to the last 50 different ones |
| `last-error.json` | the error that ended the last run, until the next start |
| `stop.json` | what the last stop has cut off, by kinds and ids only, and whether that was told |
| `import-reprise.json`, `import-chats.json`, `import-notes.json`, `import-notion.json` | `{ startedAt }` while such an import, or the reading of a Notion workspace, goes on |

## Still open

- A start that the app gives up because it went silent counts as an unclean stop here.
- Sending a crash report is not built, and would be off until the user switches it on (#170).

## A mistake in the window

- **One part fails, the rest works on** (#727). Each view, the inspector, Settings and each dialog has a boundary of its own: a mistake while it is drawn, or in an effect, leaves one sentence there with “Try again” and “Report a problem”. It is drawn again only when somebody presses that, so a part that fails again does not go round.
- `Pages` and `Dialogs` (`apps/desktop/src/components/Parts.tsx`) are where `App.tsx` mounts the views and what lies over them. Whatever is put in there has a boundary; a new view needs nothing else. A dialog that a view opens is wrapped with `dialogPart`.
- `LastNet` is around the whole window, for what no part catches. It uses no workspace, setting or catalog, so its few texts are in its own file.
- What somebody was writing in the part is shown to copy, and is only in memory. Passwords and keys are left out.
- solumd gets the class of the error and its place in the code, once for each window (`POST /api/recovery/errors`), and never the message. When that fails, nothing is said.
