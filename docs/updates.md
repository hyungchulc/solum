# Check for updates

Issue #134. Solum tells the user about a new version and installs it only after a press. This page covers the core
rules that exist today (`packages/core/src/updates/updateCheck.ts`). Fetching the feed over the network, checking on a
schedule, the built-in public key, the Settings menu item, downloading the file, stopping the daemon cleanly and
replacing the app (#20, #127) are later slices; nothing in the app calls these functions yet.

## The signed feed

An update feed is one small JSON document (at most 256 KB):

```json
{ "format": "solum-update", "payload": "<base64>", "signature": "<base64>" }
```

- `payload` is the base64 of the release JSON (UTF-8, at most 128 KB).
- `signature` is the 64-byte Ed25519 signature of the **payload bytes**, base64 encoded. The app holds the owner's
  Ed25519 public key (PEM); anything this key did not sign is refused with `UpdateCheckError`.
- The release JSON has exactly four fields: `version` (`major.minor.patch`, no leading `v`), `notes` (at most 50 000
  characters), `publishedAt` (a date the ISO parser accepts) and `files` (1–50 entries).
- Each file has `platform` (`darwin-arm64`, `darwin-x64`, `win32-x64`, `linux-x64`), `url` (https, no user name or
  password), `sha256` (64 hexadecimal characters, stored lower-case) and `size` (a positive whole number of bytes, at
  most 4 GB). A platform may be listed once per release.

## Checking

`verifyUpdateFeed(feedText, publicKeyPem)` checks the signature first, then the release fields, and returns the
release. `checkForUpdate({ currentVersion, feedText, publicKeyPem, platform })` returns:

- `{ available: true, file, release }` when the signed version is newer than `currentVersion` and the release has a
  file for this platform;
- `{ available: false, reason: "up-to-date" }` when it is the same or older;
- `{ available: false, reason: "no-file-for-platform" }` when it is newer but has no file for this platform.

Nothing is downloaded by this function.

## Installing

`installBlockers({ recording, jobRunning, backupRunning })` lists what must finish first, as fixed keys in the order
`recording`, `job`, `backup`; `canInstallNow(state)` is true when the list is empty. `verifyUpdateFile(bytes, file)`
compares the downloaded bytes with the size and SHA-256 of the signed release and throws `UpdateCheckError` on any
difference. `sha256Hex(bytes)` is exported for callers that log the hash.
