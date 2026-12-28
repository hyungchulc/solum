# Backup and restore

Solum keeps everything in one local workspace (`~/.solum` by default). A backup is a folder that holds a copy of that workspace, so you can go back after a bad edit, before an upgrade, or move to another computer. Backups stay on this computer. Solum does not upload them.

## What a backup holds

| Included | Left out |
| --- | --- |
| `solum.db`, a consistent snapshot made with SQLite `VACUUM INTO` while Solum runs (records, attachments list, settings, scheduler jobs and runs, usage history, conversations, trash and history) | `solum.db-wal` and `solum.db-shm` (their content is in the snapshot) |
| `uploads/`, the files of attachments | `credentials/`, the passwords and tokens of connected services |
| `memory-forest/` and `llm-wiki/`, the built-in memory folders | `locks/` and unfinished temporary files |
| `memory-plugins/`, the data that memory plugins keep in the workspace | The backup folder itself |
| `scheduler.json` and `scheduler.json.imported`, if they are still there | Memory plugin code, which stays where it was installed |

Connected memory folders outside the workspace are **not** copied. The manifest records their paths, and they need their own backup (for example with git or the folder's own sync).

Each backup folder is named `solum-backup-<time>` and contains:

- `workspace/`, the copied files
- `manifest.json`, with the format name and version, app version, time, kind (`manual`, `scheduled` or `before-restore`), counts of records, attachments, memory pages and scheduler runs, the paths of connected memory folders and plugins, and the size and SHA-256 checksum of every file

Files are written with mode 600 where the system has file modes.

## Where backups go

By default, `<workspace>/backups`. You can choose another folder in Settings → Advanced → Backup & Restore, or with `PATCH /api/backup/settings` (`directory`). Paths with spaces or non-ASCII characters work on macOS, Windows and Linux.

## Using it

- **Settings → Advanced → Backup & Restore**: Back up now, the backup folder, automatic backup with its cron schedule and how many backups to keep, and for each backup Verify and Restore.
- **Scheduler**: when automatic backup is on, a "Workspace Backup" job appears. It runs at its time, is logged with the other runs, and can be started with Run Now. After each backup, older backups beyond the chosen number are removed. 0 keeps them all.
- **HTTP API** of the daemon:
  - `GET /api/backup`: settings, folder, list of backups, next automatic run
  - `POST /api/backup`: make a backup now
  - `PATCH /api/backup/settings`: `directory`, `automatic`, `schedule`, `keep`
  - `POST /api/backup/verify` with `{ "id": "solum-backup-…" }`
  - `POST /api/backup/restore/preview` with `{ "id": … }`: the manifest, the check result, and what would be replaced
  - `POST /api/backup/restore` with `{ "id": …, "confirm": true }`

There is no separate `solum` command line tool in this version, so the API is the way for scripts.

## Verify

Verify reads the manifest, checks that every listed file is there with the same size and SHA-256 checksum, reports files that are not in the manifest, and runs SQLite's integrity check on the database. A manifest path that leaves the backup folder, and a backup made by a newer format version, are refused.

## Restore

1. The backup is checked first. A damaged backup is refused before anything changes.
2. The preview shows what the backup holds and what it replaces. Restoring needs confirmation.
3. The current workspace is backed up first (kind "Before a restore").
4. The database, uploads and built-in memory folders are replaced with those of the backup. `credentials/` and connected folders are not touched.
5. The daemon opens the database again and reloads settings, memory and the scheduler.
6. If anything fails, the workspace from before is put back.

Backups are not encrypted. Anyone who can read a backup can read its notes.
