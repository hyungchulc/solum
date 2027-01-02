# Backup and restore

Settings, Advanced, Backups. Solum does not send a backup anywhere. Unless you [encrypt your backups](#encrypted-backups), treat them like the workspace itself: anyone who can open the folder can read them.

Keep the workspace (`solum.db` and its `-wal`/`-shm` files) on a local disk. Sync folders such as iCloud Drive, Dropbox, OneDrive and Google Drive, and network filesystems such as SMB/NFS/FUSE, can copy or lock the database and its sidecar files out of step and corrupt SQLite; Solum warns for sync folders and refuses a network filesystem unless `SOLUM_ALLOW_NETWORK_WORKSPACE=1` is set (see [security](security.md)). Backups are the supported way to keep a copy somewhere else: choose a folder outside the workspace, including on another disk or cloud backup service, in Advanced, Backups.

## What is in a backup

A backup is a folder named `solum-backup-` and its date, in the folder that you chose.

| In it | Not in it |
| --- | --- |
| `solum.db`: records, trash, history, chats, rules, settings, job runs, usage, audit log | Passwords of connected messengers and secrets of MCP servers (`credentials*` files and the items in the macOS keychain, Linux Secret Service keyring or Windows Credential Manager, with their `.solum-keychain` / `.solum-keyring` index and sealed files), secrets and sign-ins of MCP servers (`credentials-mcp/`), addresses and passwords of calendars (`credentials-calendar/`), your own [API keys](security.md#models) (`credentials-models/`), the key of a [sync folder](sync.md) (`credentials-sync/`), the key by which your devices know this computer in the [network at home](devices.md#in-the-network-at-home) (`credentials-devices/`) |
| `uploads/`: the files that the database lists | Files in `uploads/` that nothing lists |
| `memory-forest/`, `llm-wiki/`, `memory-plugins/`: memory in the workspace | Memory folders elsewhere and the code of plugins. `manifest.json` says where they are. Back them up on their own |
| The list of extensions with the files of the skills, in `solum.db` | Copies of the settings files of CLIs (`config-copies/`) and of skills that others had made (`skill-copies/`) |
| `manifest.json`: format, date, counts, and the size and SHA-256 of every file | What Claude, Codex or Ollama keep. Solum never reads it |

The database is copied with `VACUUM INTO`, so it is right even while Solum writes. The files are the ones that this copy lists. Memory folders are copied again when something changes in them meanwhile. A backup gets its name only when everything is in it. Solum asks the system to write it to the disk before that. Some network and removable drives do not support this or answer too early, so check a backup there before you rely on it.

A file that the database lists and the disk does not have, and a link inside one of the folders, cannot be copied. (The folders themselves may be links. What they lead to is copied.) Such a backup is still made, and says "Not complete" with the path of each in the list, after a check, and before a restore.

Names of memory pages with a colon or a backslash, such as `10:12 notes.md` (Finder shows that one as `10/12 notes.md`), are in the backup as they are. Windows cannot hold such files, so a backup that has one can be restored only on a Mac or on Linux, and Solum on Windows says so.

What Finder and Explorer leave in a folder that you look at (`.DS_Store`, `desktop.ini`, `Thumbs.db`), and the `._name` that macOS puts beside a file `name` on a drive such as exFAT or a network share, is no part of a backup. It is not copied, and it does not make a backup count as damaged or changed.

"Back up on a schedule" turns on the job "Workspace Backup". Its time can be changed in the Scheduler. A backup can also be a step of the nightly run, with or without that job. Permissions shows both as one, and taking it back there switches both off. It keeps the number of backups that you set. Before it removes older ones, it checks the newest. When that is damaged or has gaps, it also keeps the newest one that is complete and undamaged, however old it is. It never deletes a damaged one, the ones that you made yourself, those of another workspace, or anything else in the folder.

When the folder is not there, such as on a disk that is not connected, no backup is made and the job fails. Solum tells you so.

### When it does not fit

Before the first byte, Solum works out how much a backup needs and refuses one that does not fit: "This needs 62 GB, and 41 GB are free." 300 MB have to stay free, and 2 GB after one by the schedule. An encrypted one also needs room for a copy of the database in the workspace. When both are on one disk, that counts together. See [when the disk is full](recovery.md#when-the-disk-is-full).

### When a backup is cut off

Quitting Solum ends a backup that is being made, and what was written of it goes at once. After a crash, or when the disk was taken away, a hidden folder that ends in `.partial` can stay. It is no backup. Solum removes it at the next start and before the next backup, but only when a note in this workspace (in `locks/`) says that this workspace wrote it, and nobody is writing it now. While its disk is away, the note waits.

A `.partial` folder that this workspace has no note about stays, and the Backups panel names it. It can be from an older version of Solum, or another computer that shares the folder is writing it at this moment. When none is, delete it yourself. One without encryption is readable.

When this happens to a scheduled backup, or to one that you started in the Scheduler, the run is in the history of the job as failed, and a notice says so.

### Earlier versions of memory pages

A backup has the memory with everything that Solum keeps of it: the pages, what each one was before every change, pages in the trash, and the texts of decided proposals. How long these stay in the workspace is up to you. At first they stay without an end. "Keep earlier versions of memory pages for (days)" and "Keep the trash for (days)" in Settings, Advanced set a number of days, and Memory removes them at once ("Remove earlier versions for good").

None of that reaches a backup that is there already. A word that you have removed from the workspace is still in every backup from before, until that backup goes. Scheduled ones go by the number that you keep. Delete the ones that you made yourself in their folder. The same holds for `before-restore-…` and `damaged-…` in the workspace, which Solum never deletes: Memory names them when you remove earlier versions. A restore brings back the earlier versions that the backup has, and the numbers of days are then the longer ones, see [below](#settings-after-a-restore).

## Encrypted backups

"Encrypt new backups" asks for a passphrase of at least 12 characters, twice. Nobody can recover it, and Solum does not keep it. Without it, the backups that are made with it are lost.

- **Only new backups change.** Backups without encryption stay readable for everyone, also when you turn this on, and stay restorable. Encrypted ones keep the passphrase that they were made with, also when you set another one or turn this off. Delete old ones yourself if they should not be readable.
- **The schedule asks for nothing.** The passphrase opens a key, and the key opens the backups. The workspace has the public half of the key, which can only lock, and the secret half only in the form that needs the passphrase. That form is in every backup too, so a backup and its passphrase are all that you need.
- **Restoring asks for the passphrase** before you restart. A wrong one changes nothing. Solum then checks and decrypts everything into the workspace, where nothing is encrypted, so the restart needs no passphrase and none is kept for it. Cancelling the restore removes that copy.
- **After a restore**, new backups are encrypted as they were in this workspace before, or not. A workspace where you never chose, such as on a new computer, goes on with the passphrase of the encrypted backup that you restored.

### What is in one

| File | What it is |
| --- | --- |
| `manifest.json` | Not encrypted: the date, a random id of the workspace, whether the schedule made it, whether it is complete, and the size and SHA-256 of the encrypted files |
| `key.age` | The key, encrypted with the passphrase |
| `contents.age` | The manifest of a usual backup, encrypted with the key, and which file has which number |
| `files/1.age`, `files/2.age`, … | The database, uploads, recordings and memory, each encrypted with the key |

So whoever has the folder sees how many files there are, how big each one is and when the backup was made. They see no names, no text and no counts of records.

While Solum makes one, nothing readable gets into the folder for backups, not even for a moment. SQLite can only copy the database into a file, so that copy is in the workspace (`.backup-copy-…`, mode 600) until it is encrypted. What a crash leaves of it goes at the next start. In the folder for backups a crash can leave a hidden folder that ends in `.partial`, see [below](#when-a-backup-is-cut-off). A plain backup that is being made while you turn encryption on is thrown away. The schedule then makes it again with encryption, and the app asks you to try again.

### What can be checked without the passphrase

"Check", and the check before older backups are removed, tell that every encrypted file is there and as it was when it was made. A damaged backup is found this way, never counts as a good one and is never removed. The database was checked right before it was encrypted.

Every encrypted file must also have the form that a passphrase, or that key, can open: the header, its size, and for `key.age` the exact length. A restore reads the key and the list of files through the same check, before it tries the passphrase, so a backup that it would refuse there never counts as a good one either. Before every backup, Solum checks that the key in the workspace is still the one that your passphrase had opened when you set it, and makes no backup otherwise.

Some things show only with the passphrase. What is encrypted in a file proves itself only when it is opened, so without it nobody sees when somebody has changed encrypted bytes and also the sizes and sums in `manifest.json`, which anyone with the folder can write. Such a backup counts as a good one until you restore it, and then it is refused. Damage by a disk or a copy does not look like this, because the sums do not fit then.

The database of a backup also names the files that belong to it. Each has to be in the folder of attachments. A backup whose database names a file elsewhere is refused, because Solum would send, export or remove that file as if it were an attachment. In an encrypted backup, that shows with the passphrase.

The checks also cannot tell whether you still know the passphrase, or whether somebody made the whole backup anew. Only a restore shows that. It compares what anyone can read with what only the key can tell. An old backup whose passphrase you have forgotten counts as a good one, because Solum cannot know.

### Opening one without Solum

The files are in the format of [age](https://age-encryption.org), version 1. With `age` (or `rage`) and `jq`, in the folder of the backup:

```sh
age -d -o ../key.txt key.age            # asks for the passphrase
age -d -i ../key.txt contents.age | jq -r '.files[] | [.stored, .path] | @tsv' |
while IFS="$(printf '\t')" read -r stored path; do
  mkdir -p "../restored/$(dirname "$path")"
  age -d -i ../key.txt -o "../restored/$path" "$stored"
done
```

Do this only with a backup of your own, because the paths come from it. `key.txt` opens every backup that was made with this passphrase, so delete it afterwards.

## Restoring

1. Choose a backup and confirm, with its passphrase if it is encrypted. Solum checks every file and puts a copy into the workspace, which needs as much room as the backup and 300 MB more. One that does not fit is refused before the first file is copied. A backup that is damaged, was changed, or is from a newer version is refused.
2. Close agents that use `solum-mcp`, and restart Solum. While another program has the workspace open, or when Solum cannot read one of the two databases, nothing is changed, and the next start tries again.
3. The workspace from before is moved into `before-restore-…` in the workspace. Solum never deletes it. To go back, stop Solum and move its content back.

The start checks the copy again before anything moves, and the window of the packaged app shows how far it is. A file that was checked before, when the restore was prepared or by a start that was cut off, is not read again as long as its size, its time, the time of its last change of any kind (`ctime`) and its number on the disk are what they were. What was checked is in `restore/ready-….checked`, a line for each file with its hash, and each line is sealed with the name of this one copy and the digest of its manifest. A file that was written less than three seconds before its check, or about which anything else is in doubt, is read again. A disk that changes a file without any of this telling it would be found only by a check of the backup itself.

**Cancel the restore** is in the Backups panel, and in the packaged app also in the window of a start: while the copy is checked, and when solumd does not come up. solumd then removes the copy first thing at its next start and opens the workspace as it was. When that cannot be done, it does not start, so that nothing is restored that you have called off. Once the exchange has begun, it can no longer be cancelled.

After a crash in the middle, the next start goes on where it stopped. Until then, nothing else opens the workspace.

Some things are changed on purpose:

- **Messengers are off.** The backup would otherwise answer everything that arrived since it was made. Turning one on starts at the newest message. On another computer, connect it again, because its password is not in the backup.
- **Chat messages that wait for a connection** are not sent. They stay in their chats, also when both this workspace and the backup let them wait, and you can take them back and send them again. One that was sent since the backup is there again too, so look before you send it.
- **What you have switched off here stays off**, also when the backup has it on: access for agents, HTTP for them, capture, the strict gate, and a default model or Quota.
- **When the earlier database is missing or too damaged to read, an old backup is not current consent.** Records and history are restored, but access for agents, capture, scheduled and automatic work, external model routing, Home web access and automatic Task proposals, telemetry and automatic deletion remain off or local-only until the owner chooses again. The restore receipt records `consentReset: true`; no unknown prior exclusion list or revocation is claimed recovered.
- **Steps of the nightly run are on only if this workspace had the same step on**, a prompt with the same words for the same model. The settings come back with the backup, so a step is also off when they let it do more than this workspace allowed just before: a prompt that Solum chooses a model for when the order or the choice for that kind of work names another model, or a limit of tokens is higher or gone, any prompt that may leave this computer when the budget is higher or gone, and a step that removes things when it would remove newer ones. Another order of the list is no reason. A setting that cannot be read is one. A run that was going on when the backup was made is shown as stopped. A pass that keeps a Memory Forest is always off, because Solum is an agent there only after a new yes. The Backups panel names the steps that are off.
- **No agent on this computer is let in**, because it may have been taken back since. The entry of Solum in its settings stays and lets nobody in. Add it again under Connections. The keys and the launcher in `agents` are in no backup.
- **The inbox for agents is closed**, no agent has a good token, and tasks that were open in the backup are cancelled, because they can have been done since. Open the inbox again and make new tokens.
- **On a server with a team**, somebody reads only what both the backup and the workspace of before let them read, or everybody is switched off when that cannot be told: [team access](team-access.md#export-removal-and-restore).
- **No device is paired**, and the port for devices is closed, because one of then can be lost by now. Pair them again.
- **App plugins** are all off, and each needs another look before it can be on. What they have stored is in the backup, their folders are not.
- **Memory plugins** start only when this workspace already had the same plugin from the same folder. A plugin is a program, and a backup from someone else must not start one. One that this workspace has, but is not using, is not in use after the restore either: the memory in use then stays the one of now.
- **Statements in the database that run by themselves** (triggers of SQLite) come back only when this workspace has the same ones, or when Solum makes them itself. Another one could switch on again what this list switches off.
- **Memory folders elsewhere** are connected only when this workspace already had the same folder connected.
- **Chats go to no Memory Forest** until you set that up again under Memory.
- **Extensions** of both are in the list. A restore touches no settings file and no skill folder of a CLI, so for those that this workspace has, Solum keeps what it knows it has written there, and a skill has the content of now. One that only the backup has is in the list again, and Solum shows which CLIs do not have it or have it in another way. It writes nothing into a CLI until you ask for it. New servers are meant for a CLI only when they were here and in the backup.
- **Jobs** are on only when they were on in this workspace too. They run at the times that are set here now, also when the backup has other ones. The Backups panel names those. Jobs that you made yourself are all off.
- **MCP servers** are off. When you turn one on, its tools allow no more than they did in this workspace: a tool that was off here stays off, and every other one asks first, also one that you had allowed to go without a question. The tools of a server that this workspace did not have are all off. A sign-in stays as it is here: signed in, or signed out. For a server that only the backup has, sign in again.
- **Settings** never allow more than they did here, see [below](#settings-after-a-restore).
- **Chats** that are in both keep the model that they have now, or Solum on this computer if the backup had that. One that stays on this computer now goes on doing so.
- **Saved cases of Answer Eval** keep the model that you picked only when this workspace has the same case: the same question, the same right answer and the same model. One that was edited, set to another model or deleted since the backup, and every case when the earlier database cannot be read, is answered by nobody until you pick a model for it again. Their results come back as they were. The **questions of Retrieval Eval** come back too. The model that writes them stays picked only when it was the same one here.
- **Rules about what may be done** that allow something are gone, and Solum asks again. Refusals stay, those of the backup and those of now. What an agent over MCP wanted to change then is gone, and so is the list of what was not answered in time. See [permissions](permissions.md).
- **Project profiles** that this workspace has, and the folders that they are for, stay as they are now. One that only the backup has comes back for no folder. The default profile is the one of now. No screen shows them yet.
- **What models have cost** since the backup still counts for your budget and limits. What their programs have last reported about the limits of your accounts stays as it is known here.
- **The folder for backups** and how many stay in it are the ones that are set now. So is their [encryption](#encrypted-backups).

[Device sync](sync.md) is switched off in this build. A restore never turns it on: it needs a new look and a new yes, and it removes no files from a shared folder.

An app window that was open before the restore gets no answer for what it still shows (409) until it is refreshed.

Settings, Advanced, Backups says which of these were left out, so you can turn them on again.

### Settings after a restore

A restore is no new yes. What you have switched off or narrowed since the backup stays so, and the list after the restore names each such setting. Everything else, such as the look, the language, shortcuts, how long a model thinks and the search, comes back as it was, warnings before a limit too. Setup and the question whether to share anonymous usage are about this computer, so their answers stay as they are here.

| Setting | After a restore |
| --- | --- |
| The user's own jobs in the Scheduler | They come back as they were in the backup, and all of them are off until you switch each one on. What they waited for before that starts nothing, and a chat that one writes to is off as well |
| Access for agents (MCP, also over HTTP), the bridge for Tailscale, capture, captures into memory, the exact words of what was sent, the scheduler, going on with the next model after a limit | On only if it is on in both |
| Execution Gate, flags for suspicious directives, skipping password fields, removing keys and passwords from captures | Strict, or on, if it is in one of them |
| Excluded apps, notification apps and keywords | Those of both |
| One model or Quota | One model if one of them has that, or else the choice of now. Auto and Auto + Quota of an earlier version are Quota |
| What happens to a message when there is no connection | The choice that is in both, or else "Only tell me" |
| The default model and the ones for a kind of task | The one of now, unless the backup had one that stays on this computer (Solum Local, or Ollama as a whole) |
| The order of the programs that Solum may choose | Those that are in both, in your order of now |
| Programs that are switched off for that | Those of both |
| Lists for a kind of work | Models that are in both, in your order of now. When only the backup has one, what is left of it is what that kind could reach here. Solum Local if nothing is left |
| The weakest and the strongest model for a kind of work | The weaker one |
| The names of the models of a program | As here, because neither is less |
| What Quota keeps of a subscription | The larger part |
| Budget and limits of tokens, for a month and for a day | The smaller one. 0 is no limit, so the other one counts |
| The memory in use | As in the backup, but a plugin only if it is in use here too, or else the one of now |
| Days until old pictures are made smaller, and until captures, sound, the trash, earlier versions of memory pages and the list of what was sent are deleted | The longer time, and never if one of them says never |
| Seconds between captures | The longer time |

A value that cannot be read counts as the narrowest one, and a budget that cannot be read as one cent. What a newer or another version of Solum has stored among the settings, and this one does not know, stays as it is here.

**On a new computer** nobody has chosen anything yet, so what Solum starts with counts as the settings of now, like the jobs, which are on only where Solum starts with them on. Your budget, your limits and your excluded words come back, and access for agents is off again if it was off in the backup. Capture, the Tailscale bridge, Quota, your model and automatic deletion do not turn themselves on. The names that you had given to the models of a program do not come back either. The question before the restore says so, and the list after it names them, so you can set them again. If you choose your model on the new computer before you restore, it stays.

## If the database is damaged at start

solumd runs `PRAGMA main.quick_check(1)` on `solum.db` (through the read-only helper of #264, `db/integrity.ts`) on a read-only connection before opening it. If SQLite reports damage, or a recovery was left unfinished by a stop, Solum takes the workspace's restore lease (`restore.lock`, the same exclusive lock that a restore takes) before touching any file. If another program holds that lease, nothing is moved and the start stops with a message. If the damaged live database is still in place after a lease conflict it is never replaced by an empty one.

Under the lease, Solum writes a durable journal (`.recovery-journal.json` beside the database: random temporary file created exclusively, flushed, renamed, folder flushed) before the first rename, then moves `solum.db` together with its `-wal`, `-shm` and `-journal` sidecars into a new `damaged-<timestamp>/` folder inside the workspace. Nothing is deleted and the bytes are untouched. The moves are resumed from the journal after a stop in the middle, so a database that is half moved is never mistaken for a missing one. The journal is validated before anything is moved: only `damaged-<timestamp>` folder names and the database/sidecar file names are accepted, and a link, a broken or unknown marker, or a file that is not a regular owned file stops recovery fail-closed (`journal-invalid`) instead of moving anything.

Solum then looks in the configured backup folder (remembered in `.backup-folder` beside the workspace, so a damaged settings table cannot hide it) for the newest backup that is proven to belong to this workspace: the workspace id is pinned beside the database in `.workspace-identity` together with the canonical workspace folder, a backup is considered only when its manifest's workspace id matches that pin, the pinned folder is still this workspace's real path, and the verified backup database itself carries the pinned workspace id in its settings table — a manifest claiming the id is not enough. Backups of other workspaces in the same folder are skipped. A backup that fails the manifest and SHA-256 checks is skipped for the next older verified one. The chosen backup is restored with the normal restore steps above, bound to the exact manifest digest that was verified (so a backup changed between the check and the copy is refused as stale), and `/api/bootstrap` (`databaseRecovery`, outcome `restored`) and the start log say which backup was used and where the damaged copy is kept.

Three outcomes are reported as `databaseRecovery`:

- `restored`: a verified backup of this workspace was put in place. The damaged database cannot say what you had switched off since that backup, so it is not current consent and counts like a [new computer](#settings-after-a-restore): access for agents, capture, scheduled and automatic work, external model routing, Home web access and automatic Task proposals, telemetry and automatic deletion remain off or local-only until you choose them again. The restore receipt records `consentReset: true`. Look at the list in Settings, Advanced, Backups.
- `empty`: you explicitly chose to continue with an empty workspace (`chosen: "empty"`). Solum starts with a new, empty database and says so; the damaged files stay in `damaged-…/`.
- `awaiting-choice`: there is something to choose and Solum does not choose by itself — the workspace identity is not pinned or the pin is for another folder (`identity-unverified`), the manifest claims this workspace but the verified database belongs to another one (`backup-identity-mismatch`), the newest verified backup of this workspace is encrypted and needs its passphrase (`encrypted`, with the backup named in `candidate`), every backup of this workspace is damaged (`backup-damaged`), the backup folder is not there (`folder-unavailable`), no backup folder is configured or the folder has no backups at all (`no-backup`), the restore itself failed (`restore-failed`), or the recovery journal cannot be trusted (`journal-invalid`). **No workspace database is opened while awaiting choice**: nothing is written to the workspace (the pinned identity and encryption settings stay as they are, no new workspace id, no new backup), MCP and the scheduler do not start, and every route is refused with 503 except the read-only recovery status (`GET /api/bootstrap`, `GET /api/health`), the backup list (`GET /api/backups`) and the owner's explicit choice: `POST /api/backups/restore` (with `confirm`, the shown `workspace`/`folder`/`digest` and the passphrase for an encrypted backup — the next start applies it and resolves the waiting state) or `POST /api/recovery/continue-empty` (`confirm: true` — keeps the damaged copy in `damaged-…/` and the next start opens a new empty workspace with the notice). Recovery choices require the managed application transport, the explicit current `X-Solum-Workspace` and `X-Solum-Request: 1` headers, and `confirm: true` with the exact `recoveryJournal` hash shown by the recovery status. The recovery workspace key changes on every waiting daemon start. A positively pinned current workspace identity is required for a backup restore and for every other waiting state; a workspace that was never pinned (it never made a backup, so it has no workspace id yet) can still choose the empty workspace for its `no-backup` waiting state by the exact journal and directory identity, and remains read-only in any other state. The chosen backup must carry the same identity in its manifest and its independently verified copied or decrypted database. The backup choice remains bound to the shown workspace, folder, manifest digest and name. A pending restore blocks both another backup choice and continuing empty; cancelling it needs the exact ready restore id/digest and the current recovery hash. A changed or non-regular journal cannot authorize a mutation. Every choice is made under the exclusive restore lease; the application must restart after a successful choice, and a ready recovery restore is not applied if the journal changed in the meantime. The waiting state persists across restarts until one of those choices is made. A workspace with no backup folder configured or a folder with no backups waits the same way (`no-backup`) and is never opened until you choose the empty workspace or restore a backup.

`solum doctor` reports the state as `database.integrity` without writing to the file. `SOLUM_SKIP_DB_CHECK=1` skips the startup check for development; solum-mcp and one-shot opens do not run it.

To move to another computer, copy the backup folder there, choose the folder that it is in, and restore.
