# Backup and restore

Settings, Advanced, Backups. Solum does not send a backup anywhere. It is not encrypted, so treat it like the workspace itself.

## What is in a backup

A backup is a folder named `solum-backup-` and its date, in the folder that you chose.

| In it | Not in it |
| --- | --- |
| `solum.db`: records, trash, history, chats, rules, settings, job runs, usage, audit log | Passwords of connected messengers (`credentials/`) |
| `uploads/`: the files that the database lists | Files in `uploads/` that nothing lists |
| `memory-forest/`, `llm-wiki/`, `memory-plugins/`: memory in the workspace | Memory folders elsewhere and the code of plugins. `manifest.json` says where they are. Back them up on their own |
| `manifest.json`: format, date, counts, and the size and SHA-256 of every file | What Claude, Codex or Ollama keep. Solum never reads it |

The database is copied with `VACUUM INTO`, so it is right even while Solum writes. The files are the ones that this copy lists. Memory folders are copied again when something changes in them meanwhile. A backup gets its name only when everything is in it. Solum asks the system to write it to the disk before that. Some network and removable drives do not support this or answer too early, so check a backup there before you rely on it.

A file that the database lists and the disk does not have, and a link inside one of the folders, cannot be copied. (The folders themselves may be links. What they lead to is copied.) Such a backup is still made, and says "Not complete" with the path of each in the list, after a check, and before a restore.

"Back up on a schedule" turns on the job "Workspace Backup". Its time can be changed in the Scheduler. It keeps the number of backups that you set. Before it removes older ones, it checks the newest. When that is damaged or has gaps, it also keeps the newest one that is complete and undamaged, however old it is. It never deletes a damaged one, the ones that you made yourself, those of another workspace, or anything else in the folder.

When the folder is not there, such as on a disk that is not connected, no backup is made and the job fails. Solum tells you so.

## Restoring

1. Choose a backup and confirm. Solum checks every file and puts a copy into the workspace. A backup that is damaged, was changed, or is from a newer version is refused.
2. Close agents that use `solum-mcp`, and restart Solum. While another program has the workspace open, nothing is changed, and the next start tries again.
3. The workspace from before is moved into `before-restore-…` in the workspace. Solum never deletes it. To go back, stop Solum and move its content back.

After a crash in the middle, the next start goes on where it stopped. Until then, nothing else opens the workspace.

Some things are changed on purpose:

- **Messengers are off.** The backup would otherwise answer everything that arrived since it was made. Turning one on starts at the newest message. On another computer, connect it again, because its password is not in the backup.
- **Memory plugins** start only when this workspace already had the same plugin from the same folder. A plugin is a program, and a backup from someone else must not start one.
- **Memory folders elsewhere** are connected only when this workspace already had the same folder connected.
- **Chats go to no Memory Forest** until you set that up again under Memory.
- **Jobs** are on only when they were on in this workspace too.
- **The folder for backups** stays the one that is set now.

An app window that was open before the restore gets no answer for what it still shows (409) until it is refreshed.

Settings, Advanced, Backups says which of these were left out, so you can turn them on again.

To move to another computer, copy the backup folder there, choose the folder that it is in, and restore.

## Encrypted backups (in progress, #166)

A passphrase-encrypted backup option is not wired into the app yet. The age v1 passphrase (scrypt) helper that it will use is in `packages/core/src/backup/age.ts` (`ageEncrypt`, `ageDecrypt`); files it writes open with standard `age` or `rage` tools and the other way round. It is a synchronous in-memory helper: factor 18 (the default) needs about 256 MiB and blocks while scrypt runs, and files up to factor 22 are accepted on read. Before it is wired into backup and restore, the daemon needs to run it off its main loop (worker/streaming) with a memory policy, and a Settings toggle and passphrase prompt must be added. Until then, backups stay unencrypted as described above.
