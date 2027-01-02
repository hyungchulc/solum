# Updates of the app

Issue #134. Solum looks for a newer version of itself, gets it, puts it in place on a Mac, and can go back to the version from before.
Everything needs a press at first. Two switches in Settings → About Solum → Updates, both off, let it look once a day and install by itself.

**This build has no updates.** The address and the public key are empty in
[`updateSource.ts`](../packages/core/src/updates/updateSource.ts), because they are the owner's to give. As long as they are, the app says so,
shows no button for it and asks nobody. Nothing here has been tried with a real release or on a real Mac.

## What the owner has to provide

1. **A key pair, Ed25519.** `openssl genpkey -algorithm ed25519 -out solum-updates.pem` makes the secret key, and
   `openssl pkey -in solum-updates.pem -pubout` prints the public one. The secret key stays off GitHub and off the build machine. Whoever has it
   can sign an update, and without it no installed Solum can ever be updated again, so it needs a backup in a safe place. There is one key, and
   no way yet to change it but a release that is signed with the old one and has the new one in it.
2. **A folder at an https address**, such as `https://updates.example/solum/`, with the slash at its end. It needs no program behind it, only
   files. It has `stable.json`, `beta.json` when there are betas, and the archives for the Mac, **at the same host and port**. (A file for Linux may be elsewhere, because Solum only opens the page there.) Up to three redirects are
   followed for an archive, and only at that host. So the download address of a GitHub release does not work as it is, because GitHub leads to
   another host.
3. Both of them in `UPDATE_SOURCE` in `updateSource.ts`, in the commit that the release is built from. A test fails when only one is there.
4. **For each release:** the app signed with a Developer ID and notarized as in the [release checklist](release-checklist.md), always by the
   **same team** and with the identifier `dev.solum.app`. Then one archive for each kind of Mac, with `Solum.app` and nothing else in it:
   `ditto -c -k --keepParent Solum.app Solum-1.5.0-arm64.zip`. Staple the notarization before that. The version in the `Info.plist`
   (`version` in `tauri.conf.json` and `Cargo.toml`), the one in `packages/daemon/src/version.ts` and the one in the feed have to be the same.
5. **The feed**, made and signed on a computer that has the secret key. The form is below. It is replaced as the last step, once the archives can
   be reached.
6. A release that turned out bad is answered with a **higher** version. An older feed is refused by everybody who has seen the newer one.
7. A change of the database that an older version cannot read raises `DATA_FORMAT` in `packages/core/src/db/oneDb.ts` by one.

## The signed feed

A small JSON document (at most 256 KB):

```json
{ "format": "solum-update", "payload": "<base64>", "signature": "<base64>" }
```

- `payload` is the base64 of the release JSON (UTF-8, at most 128 KB) in canonical RFC 4648 form (re-encoding must give the same text) and must
  decode as valid UTF-8. The feed and the payload JSON must not repeat a key in any object.
- `signature` is the 64-byte Ed25519 signature of the **payload bytes**, base64 encoded, such as from
  `openssl pkeyutl -sign -rawin -inkey solum-updates.pem -in release.json`. Anything the key of the build did not sign is refused.
- The release JSON has `version` (`major.minor.patch`, no leading `v`; a beta has a number of its own too), `notes` (at most 50 000 characters,
  plain text or Markdown), `publishedAt` (an actual ISO 8601 date-time with `Z` or an offset) and `files` (1–50 entries). It may have `notesIn`,
  the notes in other languages of the app by their code, such as `{ "ko": "…" }`; a language that is missing sees `notes`. It has
  `"channel": "beta"` in `beta.json`. Without `channel` it counts as stable, so a beta cannot be passed off as a stable release. 
- Each file has `platform` (`darwin-arm64`, `darwin-x64`, `win32-x64`, `linux-x64`, and `win32-arm64` and `linux-arm64`, for which nothing is
  built yet), on Linux `package` ([below](#linux)), `url` (https, no user name or password), `sha256` (64 hexadecimal characters) and `size`
  (bytes, at most 4 GB). A platform may be listed once, on Linux once for each kind of package.
- `page` is the https address of the page about this version. It is needed as soon as one file names a `package`.

An app that does not know a field or a name refuses the whole feed. So a new one has to be in the app before the first feed that has it. No
released app reads a feed today.

## What goes out

A look is one `GET` of `stable.json` or `beta.json`, with the same headers from everybody: `User-Agent: Solum`, and nothing about the version, the
system, the language or the person. There is no id, no cookie and no count. As with every request, the server sees the address of the
connection, and at a download which archive it is. Setup, incognito and private mode change nothing about that; in incognito Solum does not look
by itself, and a look after a press is not written down.

## The rules

| Step | Rule |
| --- | --- |
| The address | Part of the build. No setting, environment variable, agent or feed can name another one, and no redirect of the feed is followed |
| The feed | At most 256 KB in 30 seconds, status 200 only, signature first, then every field |
| An old feed | The highest version that each channel has offered is kept in the workspace, and a lower one is refused. The version has to be higher than the one that runs |
| The archive | Only at the host of the build, also after a redirect. Written to a `.partial` file with exactly the size and SHA-256 of the signed release, or it goes. Nothing coming for a minute ends it. The app shows how far it is, and Stop leaves nothing |
| Before an install | The archive is read once more against the signed feed. Solum waits for the microphone, a job, import, export or model download, a Task, an answer, a backup or restore and the end of incognito, names what it waits for, and can be called off |
| The backup | Made in the folder for backups before the app is replaced. Without such a folder the app asks, and goes on without a backup only after a press on exactly that. By itself it never does |
| The new app | Unpacked beside the running one. It has to be `Solum.app` with the identifier and the version of the feed, for this version of macOS, whole, and signed by the same Apple team as the app that runs. A copy that nobody has signed installs nothing |
| The end of `solumd` | The app asks once more what is running, and then quits in its usual way, so `solumd` ends as with every quit. If it cannot be ended, nothing is replaced |
| The exchange | The unpacked app is checked once more, because waiting for a meeting can take hours: identifier, version, macOS and signature. If anything is wrong, nothing is replaced. Then one step of the file system changes the places of the two apps. The old one stays beside the new one as `.Solum-before` |
| After it | macOS opens the app again. Once `solumd` has answered, the version counts as healthy. What is new is shown until it is closed |

By itself (both switches on), Solum gets a new version when the window sees it, and installs it when the window is not in front, nobody has used
it for ten minutes, and nothing is written or open in it. It then opens behind the other windows. A version that the user went back from is never
installed by itself.

## Linux

One computer with Linux can have Solum as a `deb`, a `rpm` or an `appimage`, and these cannot replace each other.

| Installed as | What Solum may do with a new version |
| --- | --- |
| `deb`, `rpm` | Say that there is one, and open its page after a press. The files belong to the package manager, so Solum never replaces one |
| `appimage` | The same, for now. It is a single file that its owner could replace, after the signature and the SHA-256 are checked. The code that puts an app in place works only on a Mac yet (#173) |

- **The kind has to be exactly the same.** A computer with a `deb` hears only of a version that has a `deb`. When a release
  has none, the answer is `no-file-for-platform`, also when it has an AppImage, and also when it has a file for `linux-x64`
  that does not say what it is. Whoever asks without a kind gets only such a file, as before.
- **The answer has no `file`,** so that nothing can download and install one by mistake.
- **How Solum knows its kind:** the build writes the file `package-kind` beside `runtime` and `daemon`, with one word in it, and
  a different one in each package (`scripts/build-linux-package.mjs`). `installedPackage(folder)` reads it. The variable
  `APPIMAGE` does not count, because every program that an AppImage starts gets it too. Without the file, as in a build from
  the source, nobody knows the kind and nothing is guessed.


## Going back

The version from before the last update stays, one of them. Settings has a button for it, and so has the screen that says that Solum could not
start. Its signature is checked again. The workspace stays as it is, and is not taken back.

The database has a number for its form (`DATA_FORMAT`, stored as SQLite's `user_version`). When the new version has raised it above what the old
one knows, the way back is closed, and the app names the backup from right before the update. An old version that is put there by hand refuses
such a workspace and such a backup too, and changes nothing in it.

## A stop in the middle

- A look or a download: nothing is left. The next start removes a half file.
- After the download: the archive stays, and is offered again after its signed feed was checked again.
- While the new app is unpacked: the next start removes `.Solum-new`.
- Before the exchange: the old app starts, says that the update was not put in place, and removes the rest.
- After the exchange: the new app starts. `updates/install.json` in the workspace says so.

## Where it cannot

- **From a disk image, a read-only disk, or a place where macOS runs an app that was never moved:** the app says to move it to Applications.
- **Where the account may not write**, such as an app that an administrator has installed: the app says so. Solum asks for no password.
- **Windows and Linux:** the app says when there is a newer version, and that it comes the way that Solum was installed. A package there belongs
  to the package manager, and there is no published build yet ([#156](https://github.com/hyungchulc/solum/issues/156)).
- **A self-hosted server** has no updates from here. That part of the issue is open.
- **A new version whose window stays empty** although `solumd` works has no screen that could offer the way back. Then the old app can be put
  back by hand: quit Solum, and in Finder rename `.Solum-before` beside it to `Solum.app`.

## Where the code is

`packages/core/src/updates/` has the rules, the address and the download. `packages/daemon/src/updates.ts` decides when, and keeps
`updates/state.json`. Only the `solumd` that has the lock of the workspace reads and changes that folder. A `solum-mcp` that an agent starts does not. `apps/desktop/src-tauri/src/app_update.rs` puts the app in place, with its decisions tested on every Unix, and
`app_update.m` asks macOS about signatures. `apps/desktop/src/appUpdate.ts` is the order between the two, and `components/Updates.tsx` what
one sees. What is left on the disk is in [Removing Solum](removing-solum.md).
