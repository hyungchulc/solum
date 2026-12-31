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

- `payload` is the base64 of the release JSON (UTF-8, at most 128 KB) in canonical RFC 4648 form (re-encoding must
  give the same text) and must decode as valid UTF-8. The feed and the payload JSON must not repeat a key in any
  object (a repeated key is refused instead of letting the last value win).
- `signature` is the 64-byte Ed25519 signature of the **payload bytes**, base64 encoded. The app holds the owner's
  Ed25519 public key (PEM); anything this key did not sign is refused with `UpdateCheckError`.
- The release JSON has four fields and may have a fifth, `page`: `version` (`major.minor.patch`, no leading `v`, at most 100 characters,
  compared as exact integers with no size limit loss), `notes` (at most 50 000 characters), `publishedAt` (an actual
  ISO 8601 date-time with `Z` or an offset — a real calendar date, valid time and offset; date-only, rolled-over dates
  such as 30 February and free-form dates are refused) and `files` (1–50 entries). `page` is the https address of the page
  about this version, and is needed as soon as one file names a `package`.
- Each file has `platform` (`darwin-arm64`, `darwin-x64`, `win32-x64`, `linux-x64`, and `win32-arm64` and `linux-arm64`,
  for which nothing is built yet), on Linux `package` ([below](#linux)), `url` (https, no user name or
  password), `sha256` (64 hexadecimal characters, stored lower-case) and `size` (a positive whole number of bytes, at
  most 4 GB). A platform may be listed once per release, on Linux once for each kind of package.

A feed in the form from before, without `page`, `package` and the names for ARM, is read as before. The other way round it is
not so: an app that does not know a field or a name refuses the whole feed. So both have to be in the app before the first
feed is published. No released app reads one today.

## Checking

`verifyUpdateFeed(feedText, publicKeyPem)` checks the signature first, then the release fields, and returns the
release. `checkForUpdate({ currentVersion, feedText, publicKeyPem, platform, package })` returns:

- `{ available: true, file, release }` when the signed version is newer than `currentVersion` and the release has a
  file for this platform. On Linux with a `package`, it has `page` in place of `file`;
- `{ available: false, reason: "up-to-date" }` when it is the same or older;
- `{ available: false, reason: "no-file-for-platform" }` when it is newer but has no file for this platform.

Nothing is downloaded by this function.

## Linux

One computer with Linux can have Solum as a `deb`, a `rpm` or an `appimage`, and these cannot replace each other.

| Installed as | What Solum may do with a new version |
| --- | --- |
| `deb`, `rpm` | Say that there is one, and open its page after a press. The files belong to the package manager, so Solum never replaces one |
| `appimage` | The same, for now. It is a single file that its owner could replace, after the signature and the SHA-256 are checked. But no code in the app downloads, checks and replaces anything on any system yet, so this comes with that code (#134, #173) |

- **The kind has to be exactly the same.** A computer with a `deb` hears only of a version that has a `deb`. When a release
  has none, the answer is `no-file-for-platform`, also when it has an AppImage, and also when it has a file for `linux-x64`
  that does not say what it is. Whoever asks without a kind gets only such a file, as before.
- **The answer has no `file`,** so that nothing can download and install one by mistake.
- **How Solum knows its kind:** the build writes the file `package-kind` beside `runtime` and `daemon`, with one word in it, and
  a different one in each package (`scripts/build-linux-package.mjs`). `installedPackage(folder)` reads it. The variable
  `APPIMAGE` does not count, because every program that an AppImage starts gets it too. Without the file, as in a build from
  the source, nobody knows the kind and nothing is guessed.

## Installing

`installBlockers({ recording, jobRunning, backupRunning })` lists what must finish first, as fixed keys in the order
`recording`, `job`, `backup`. The state must be a plain object with its own data property `true` or `false` for all
three; inherited values, getters, a class instance, a missing/partial, non-boolean or unknown field throws instead of
being read as "not running". Each blocker is read once into an immutable snapshot. `canInstallNow(state)` is true only
when every blocker is explicitly false. The installer must call it again while it holds install ownership, right before
it stops the daemon. `verifyUpdateFile(bytes, file)` compares the downloaded bytes with the size and SHA-256 of the signed
release and throws `UpdateCheckError` on any difference. `sha256Hex(bytes)` is exported for callers that log the hash.

## What the fetch/install slices must still do

- **Bind the exact verified data** — the downloaded installer must be the file object from the verified feed for this
  platform, and its size/SHA-256 checked against that object, not a URL or name parsed again.
- **URL and redirect policy** — the https URL is already checked (no user name, https only); the fetch slice must pin
  the expected host/origin and state its redirect rule (no cross-origin redirects, https only) before following any.
- **Replay and downgrade protection** — `checkForUpdate` already refuses a version that is not newer than the running
  one. The install slice must persist the highest version it ever installed and refuse anything lower, so an older but
  validly signed feed cannot be replayed.
- **Built-in key and opt-in** — the owner's public key is built into the app and checking stays off until the user
  switches it on; hash/compare the exact key bytes rather than reading a key from the feed.
