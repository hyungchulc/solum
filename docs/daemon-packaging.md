# Native packaging prerequisite: daemon resources

Solum's Tauri window currently relies on a separately running daemon. A native
distribution needs a relocatable daemon resource tree before a launcher can
own its lifetime. The staging tool assembles that tree without copying a pnpm
installation, workspace symlinks, private settings, credentials, test outputs
or developer-specific absolute paths.

From a clean checkout, after installing the locked dependencies:

```sh
pnpm --filter @solum/daemon... build
node scripts/stage-daemon.mjs /absolute/path/to/new-daemon-resource
node --test scripts/stage-daemon.test.mjs scripts/daemon-ownership.test.mjs scripts/managed-daemon-ready.test.mjs
```

The output directory's parent must already exist. The output itself must not
exist; the tool will not overwrite even an empty directory. It copies compiled
runtime modules corresponding to source files, package metadata required for
Node ESM resolution, and the Solum license. It fails if an expected build
artifact is missing or the current runtime dependency/entry-point contract
changes. Use a clean build; the staging tool does not compile or verify the
freshness of previously compiled JavaScript.

The staged tree contains:

- `daemon/dist/server.js`, the daemon entry point;
- `daemon/dist/mcpStdio.js` and `daemon/dist/solum.js`, the other CLI entries;
- `daemon/package.json` with `solumInstalled`, by which `solum-mcp` knows that it lets in only agents with a key;
- `node_modules/@solum/core/dist/` and minimal runtime package metadata;
- `node_modules/@solum/core/plugins/`, the [plugins that come with Solum](plugins.md#what-comes-with-solum), as they are in `examples/`;
- `LICENSE`.

The automated smoke test moves the output to a new folder, launches it with an
explicit local Node executable and empty PATH, uses a disposable workspace and
a loopback port, writes one synthetic record, shuts down and reopens to verify
persistence. It also checks that existing output is untouched and missing build
artifacts fail before creating output. No external model or real workspace is
needed.

The daemon executable now reserves the loopback port before it opens or
restores a workspace. A port already in use therefore cannot create or alter
that workspace. It also acquires an exclusive OS-released SQLite lock in
the canonical workspace folder, so a second daemon on another port
(including through a directory alias) refuses startup. The empty ownership
file is deliberately retained; deleting it while a daemon runs would
undermine the lock. It is not a backup artifact or a security/authentication
boundary. Older daemon builds that do not take this lock are not protected.
Other tools such as the stdio MCP retain their existing database
and restore safeguards.

Readiness is announced only after the workspace and HTTP routes have
initialized. Before that, the listener returns a generic 503. Graceful
shutdown drains work and closes the database, then explicitly terminates the
process so a plugin timer or watcher cannot outlive the OS-released lock. The process tests use only
disposable workspaces and verify port refusal, concurrent starts, aliases,
crash recovery, pending restore preservation, and shutdown with a live plugin timer.

Agents on this computer do not start these files by their place. They start `agents/solum-mcp` in the workspace, a
small script that solumd writes again at each start with the Node and the `mcpStdio.js` of that moment
([why](research/local-agents.md#why-a-launcher)). `scripts/stage-daemon.test.mjs` moves the staged tree in between.

## Pinned Node runtime

Do not copy Node from Homebrew or depend on the user's PATH: those executables
may refer to other files in a developer's installation. The staging tool takes
a locally supplied, official Node.js 24 LTS archive for `darwin-arm64`,
`darwin-x64`, `linux-x64` or `win-x64`, pinned to Node **v24.24.0** (the December 2026 security release).
It checks the exact archive size and SHA-256 before unpacking only the
`bin/node` executable (`bin/node.exe` for Windows) and `LICENSE` into a new resource directory. It also
writes `runtime.json` with the pinned release, target, source URL and archive
digest. The resource does not contain npm, a package manager, a shell script,
or a path to the build machine. There is no download at app startup.

The version and digests in `scripts/stage-node.mjs` were taken from the
[official release](https://nodejs.org/en/blog/release/v24.24.0) and
[signed checksum file](https://nodejs.org/dist/v24.24.0/SHASUMS256.txt).
Maintainers should independently verify the release signature before changing a
pin: use an isolated GPG home, get the release public key from the official
[Node.js release keys repository](https://github.com/nodejs/release-keys),
check its full fingerprint, then verify the detached signature
`SHASUMS256.txt.sig` against `SHASUMS256.txt`. For this version the expected
signer is `5BE8A3F6C8A5C01D106C0AD820B1A390B168D356`. Review the new signed
hashes and sizes for all targets, update the pins together, and repeat the
native smoke tests. Do not accept an unpinned archive or quietly fall back to a
system Node. No release key, archive or executable needs to be committed.

For example, on a macOS build host, using the archive from
`https://nodejs.org/dist/v24.24.0/`:

```sh
node scripts/stage-node.mjs darwin-arm64 \
  /absolute/path/to/node-v24.24.0-darwin-arm64.tar.gz \
  /absolute/path/to/new-node-resource
# For Intel, use darwin-x64 and the corresponding signed archive. Linux has linux-x64.
# Windows has win-x64, with the .zip file. It can be staged on every system.
node --test scripts/stage-node.test.mjs
```

All output paths must be new. The input must be a regular file, not a symlink,
and its bytes must match the pinned archive. Extraction uses the host's
`/usr/bin/tar` and fixed member names, not arbitrary archive paths. The zip for
Windows is read by the script itself, in the same way. The
script reads a bounded archive snapshot (at most 128 MiB), hashes that same
snapshot, and never extracts unverified bytes. It is a build-host tool, not a
sandbox against somebody who can concurrently replace build directories.

After building the Solum sources, run the existing relocation and process
tests using the staged runtime itself (choose the host's architecture). Move
the staged runtime directory first to test that it is relocatable:

```sh
pnpm --filter @solum/daemon... build
NODE=/absolute/path/to/relocated-node-resource/bin/node
env -i HOME=/absolute/path/to/disposable-home PATH= "$NODE" --version
env -i HOME=/absolute/path/to/disposable-home PATH= "$NODE" --test \
  scripts/stage-node.test.mjs scripts/stage-daemon.test.mjs scripts/daemon-ownership.test.mjs
```

Keep the Node license alongside the runtime when constructing the native
bundle. Inspect its architecture and dynamic libraries on each target; a
staged x64 file inspected on an arm64 Mac is not an Intel runtime test.

This is **not** a self-contained macOS app or distribution build. The tools
stage daemon and Node resources separately. They do not add a Tauri resource
mapping, start/stop a sidecar in the window, change the fixed daemon endpoint,
or sign/notarize anything. A future native launcher must use the correct
verified resource directory, manage only its own daemon, fail safely if a port
or workspace is occupied, and handle graceful shutdown. Issue #20 remains
open through native integration, actual install, and signed/notarized build
verification.

A native launcher can opt into an attributed startup receipt by setting
`SOLUM_MANAGED_LAUNCH=1` on its own child process with stdin and stdout both
redirected to pipes. Generate 32 fresh random bytes for each launch, and send their
64-character lowercase hex representation plus LF through stdin. With
`SOLUM_MANAGED_LIFELINE=1`, as the app does it, keep the pipe's write end open
for as long as the launcher lives. The line `quit` asks the daemon to end in order,
as SIGTERM does, and is the only thing that it takes after the challenge. The app
writes it on Windows, which has no such signal. The end of the pipe tells the
daemon that the launcher is gone, and the daemon ends as with SIGTERM
([recovery](recovery.md#when-the-app-is-gone-and-solumd-is-not)). Without that
variable, close the write end. The daemon requires this exact frame (and EOF
without the variable) within five seconds before binding a listener or opening a workspace. It never
echoes the raw challenge. Ordinary CLI launches (without this variable) do
not read stdin.

After the listener, exclusive workspace lease, context, HTTP routes,
scheduler and channel runtime are ready, the daemon writes one line to
stdout beginning with `SOLUM_MANAGED_READY `, followed by a JSON object:

```json
{"version":1,"digest":"<SHA-256 of the 64 ASCII hex characters, not LF>","pid":123,"port":47821}
```

Before that it writes a line for each thing that the start does, beginning with
`SOLUM_MANAGED_PROGRESS ` and followed by a JSON object with the same version and
digest, and at most twice a second for one step:

```json
{"version":1,"digest":"<as above>","step":"restore","done":12000,"total":86000,"percent":14,"bytes":123456}
```

`step` is one of `lock`, `restore`, `exchange`, `database`, `recover`, `open`,
`memory` and `start`. Everything else is a number and optional. `quiet` says for
how many seconds the step may say nothing. No line holds a path or a name, and
none is a sign of readiness.

The launcher must drain stdout, match the exact version/digest/PID/port
against its own fresh challenge and process handle, and enforce a bounded
wait for something new, not for the whole start. A line that repeats the one
before is nothing new. A daemon that waits for the lock of the workspace
and ends while its last step is `lock` did not get it. It must not claim a daemon based on a log message or a
successful `/health` response alone. Failed launch, missing receipt, exited
child or inconsistent metadata is not readiness; terminate only the child
the launcher owns. This receipt attributes startup to that process, not
to another listener. The receipt digest is public and is **not** an HTTP
credential. Managed HTTP instead requires exactly one `X-Solum-Managed-Token`
header on every main daemon data request (including health, bootstrap, MCP and
media). Its lowercase hex value is SHA-256 of the ASCII bytes
`solum-managed-http-v1` followed by one NUL byte and the exact 64 ASCII hex
challenge characters (no LF). Both processes keep the derived credential
only in private memory. Before sending any credential or body, the trusted
native launcher must establish a fresh HTTP/1.1 TCP connection to the owned
endpoint and send exactly one bodyless `GET /api/managed-proof` with
`X-Solum-Managed-Nonce` (fresh 32 random bytes as lowercase ASCII hex).
This is the only unauthenticated managed route. It returns status 204,
no body, and `X-Solum-Managed-Proof`: lowercase hex HMAC-SHA256 keyed by
the ASCII derived credential, over ASCII `solum-managed-proof-v1`, one NUL
byte and the exact nonce characters. No workspace or readiness information
is returned. The launcher verifies the proof in constant time and sends
one authenticated data request **on that same TCP connection**, within
five seconds, with no redirect, reconnect, retry or connection pool reuse.
The daemon consumes the proof on the next request and closes the connection.
Malformed or repeated proofs, duplicate raw Host/Origin and credentials,
noncanonical Host or wrong port are refused. Proof computation is globally
rate-limited (512 burst, 256/second) and socket state is weakly held. Never
put the credential in a URL,
webview JavaScript, local storage, logs or the receipt. An authenticated
request still passes the existing Host/Origin checks and route-specific
workspace and user-action guards. No anonymous media or preflight exception
is provided: the trusted native IPC/media protocol authenticates media too.
Manual daemon and browser development launches retain their existing local
HTTP workflow. The separate opt-in inbox listener retains its own scoped
agent token protocol, not this app capability.

### Authenticated packaged launcher and frontend

The native Tauri host validates canonical bundled resources, opens a dynamic
IPv4 loopback port for its own direct child, and requires a proved positive
health response before admitting the workspace. The webview uses native IPC
for relative API paths and a narrow authenticated media protocol, never a
direct loopback URL. Startup, transport failure, and child exit fail closed;
the desktop cannot adopt an unrelated listener. Browser development remains
a separate, explicit same-origin workflow.

The app shuts down only its retained direct child on final exit (three-second
grace and force/reap fallback). One more process it may end, on the user's press:
a daemon of an earlier app that is gone, when it is proved to be that. With
`SOLUM_CANCEL_RESTORE=<id>` in a managed launch, the daemon first calls off that
restore if it still waits. On a Mac, `SOLUM_LANGUAGE` is the first language in
the System Settings, such as `ko-KR`, for what solumd writes by itself while the
language of the app follows the computer. It constructs a bounded PATH of normal system
and user CLI install locations, including ~/.local/bin and ~/.grok/bin;
it does not execute login shell startup scripts. solumd adds, after these, the
folders in the home folder where nvm (its default version), fnm, asdf, mise,
nodenv, pyenv, Volta, npm, pnpm, Bun and Deno put programs, when they are
there (`packages/daemon/src/programFolders.ts`). It looks once, at its start.
For nvm, the first recognized install root is used; an explicit system, unavailable, invalid or cyclic
default never silently selects a newer Node. An absent/empty default or the aliases
node/stable select the latest installed version. Alias files are bounded regular
files, not linked files, linked alias directories or devices; new program folders must resolve within the home
folder. The fnm default directory may link to another directory inside home. A
program that is somewhere else needs an explicit existing CLI install path, such
as a link in ~/.local/bin. See
[native transport](native-authenticated-transport.md) and
[frontend transport](managed-frontend.md) for the protocol and limitations.
Actual installed lifecycle, migration, provider, media, CSP and release
artifact checks remain in the release checklist; no public distribution is
implied by the implementation.

### Local headless macOS bundle/DMG (no Finder automation)

On a macOS release host, install a trusted **exact** Tauri CLI version first
(local desktop `node_modules/.bin/tauri` or an installed `cargo tauri`). The
builder does not run `pnpm dlx`, install packages, or download a runtime itself.
Supply the official pinned Node archive that `stage-node.mjs` verifies; an
existing pinned-name archive in the system temp `solum-node-cache` is also
accepted only after that verification. For example, substituting the exact
version of the trusted CLI you installed:

```sh
pnpm release:mac:local --tauri-cli-version X.Y.Z \
  --node-archive /absolute/path/to/official-node-archive.tar.gz \
  --output /absolute/path/to/new-Solum.dmg
```

Set `APPLE_SIGNING_IDENTITY=-` for the command to have the whole app signed ad hoc, as the package check does. The build
then has the hardened runtime and one sealed signature. macOS ties its permissions, such as Screen Recording, to that signature, so it
asks again after each new build.

**With a team signature.** Every build has the helper that [records the screen](native-capture-ingest.md). A build with a team
lets it check signatures too. Give one validated ten-character Team ID and the exact 40-hex SHA-1 fingerprint of the
certificate of the owner (not its display name):

```sh
SOLUM_CAPTURE_LOCAL_DEVELOPMENT_TEAM_ID=YOURTEAM01 \
pnpm release:mac:local --capture-identity YOUR_40_HEX_CERT_FINGERPRINT \
  --tauri-cli-version X.Y.Z --node-archive /absolute/path/to/official-node-archive.tar.gz \
  --output /absolute/path/to/new-local-signed-Solum.dmg
```

For a Developer ID, use `SOLUM_CAPTURE_SIGNING_TEAM_ID` instead. Only one of the two can be set, and neither falls back to the
other. The builder signs Node, the two helpers and then the app, only in the private copy for the DMG, and checks each
signature with a small verifier of its own. It takes no `--skip-build` and no ad-hoc identity, picks no identity by itself, and
adds no timestamp and no notarization. The signed app is in the DMG. `appPathIsUnsignedBuild: true` labels the intermediate app.

**Check the local build.** The Apple Development path has been exercised on an Apple silicon Mac through DMG
creation and verification. Use a new output path for each build. Verify the image with `hdiutil verify`, mount it
read-only and copy Solum.app from that volume with `ditto` into an empty directory. Run
`codesign --verify --deep --strict` on the copy. Before replacing an installed app, compare the
`designated =>` lines from `codesign -d -r-` for the copy and the installed app. A change can cause macOS
to request permissions again. Keep those lines and signing identifiers private. Quit the old app and copy the
verified bundle to Applications. A local development build is for testing on that Mac. Public distribution still
requires a Developer ID release and notarization.

`SOLUM_TAURI_CLI_VERSION` and `SOLUM_NODE_ARCHIVE` are equivalent inputs.
The initial build runs only the core, daemon and desktop projects, not
the website. A fresh desktop-only dependency install can select those
projects and the root toolchain:

```sh
pnpm --filter solum --filter @solum/core --filter @solum/daemon --filter @solum/desktop install --frozen-lockfile
```

The desktop workspace lock is verified in full by pnpm's supply-chain
policy, even with filters. The website is now a separate workspace and keeps
its own frozen lockfile and the same minimum 24-hour release-age policy and
approved build scripts; website CI remains required. If either lock fails its
policy, stop and resolve that workspace's failure or wait for the cutoff.
Do not build using files left by a failed install, weaken the policy, or bypass
lock verification.

`--skip-build` skips that initial app-project build; it does not skip Tauri's
own build. The command stages resources under an invocation-owned directory
and holds an exclusive build lock in the Tauri checkout. A pre-existing lock
(including one left by a terminated build) is never removed automatically;
inspect it and ensure no build is running before manually clearing it.
A pre-existing staging folder, overlay or destination image is untouched.

The local builder additionally requires a trusted installed Swift toolchain.
It builds the two dependency-free macOS helpers in invocation-owned
SwiftPM scratch storage, with dependency resolution disabled, one worker and
the selected arm64/x86-64 macOS 14 target. The thin Mach-O executables are
staged as `Contents/Resources/speech/bin/solum-local-speech-file` and, once for
each of its two jobs, `Contents/Resources/capture/bin/solum-native-screen` and
`Contents/Resources/capture/bin/solum-native-meeting`
([why](native-capture-ingest.md#who-does-what)); the
SwiftPM scratch trees are not bundled. Even `--skip-build` builds them.
They are inert: staging does not invoke them, ask for a permission,
transcribe or record anything. The one for speech also reads single frames of the
movies of Reprise, and asks Apple's on-device model, which is only built in with the SDK
of macOS 26 or newer (Xcode 26): with an older one the app says that it was built without it. See [the helper for speech](../native/macos-speech/README.md)
and [the one for the screen](../native/macos-capture/README.md).

The staged runtime, daemon and helper resource trees are compared byte-for-byte with
the regular canonical files in the resulting `.app` and with those in the
`ditto` copy. A missing, extra, linked, non-regular, changed, or non-executable
required binary fails rather than modifying the built bundle. This is resource
integrity verification, not signing, notarization or runtime acceptance.
Nested-code signing and how macOS attributes the permissions must be
verified with the exact signed distribution artifact before invoking it from
the app; the local builder does not establish those properties.
The build tools and checkout are trusted; this is not a sandbox against a
same-user process concurrently replacing the checkout or a selected tool.

`hdiutil create` writes a temporary sibling image, with no overwrite flag;
`hdiutil verify` must succeed before it is hashed and published. An atomic
same-filesystem hard link creates the requested final name only if it does
not exist (there is no overwriting rename fallback, so filesystems without
hard links fail safely). No partial image is published; if a subsequent durability or cleanup check fails, a complete image may already exist and the command reports the error. Cleanup
removes only the invocation-owned temporary paths. A successful command
prints a local path, byte count and SHA-256; it never publishes a release,
installs the app or drives Finder. This script's fake-command regression tests
are not proof of a usable native installer or packaged daemon lifecycle.

## Windows

There is no package for Windows yet. What starts and ends solumd in the app is there, with the same
receipt, proof and requests as on a Mac, and has only been compiled and tested by CI
([#757](https://github.com/hyungchulc/solum/issues/757)). A package has to put `node.exe` into
`runtime/bin` and the daemon into `daemon` beside the app. Differences to the other systems, with
their reasons, are in [security.md](security.md#its-start-and-its-end-on-windows). Not there yet: a
second start shows no window of the first one and ends in "another service still uses the
workspace", and links, saved files and the sound of a recording do nothing
([#759](https://github.com/hyungchulc/solum/issues/759)).

## Linux

A packaged window on Linux starts and owns its solumd in the same way as on a Mac: the same
launcher, receipt, proof and requests (`managed_daemon.rs`, `managed_transport.rs`). Recording the screen, the
speech helper and the windows of Timeline and Quick Ask are only on a Mac.

```sh
pnpm build:linux:local --output /absolute/path/to/new-folder \
  --node-archive /absolute/path/to/node-v24.24.0-linux-x64.tar.gz
/absolute/path/to/new-folder/usr/bin/solum-desktop
```

This needs Rust and the packages that Tauri names for Linux, but no Tauri CLI. The folder has the
places of a Linux package: the app looks for `runtime` and `daemon` in `../lib/Solum` beside its own
folder. It can be moved. The computer that runs it needs `libwebkit2gtk-4.1-0` and `libgtk-3-0`.

### Packages for Linux

```sh
cargo install tauri-cli --version 2.13.1 --locked
pnpm build:linux:package --tauri-cli-version 2.13.1 \
  --node-archive /absolute/path/to/node-v24.24.0-linux-x64.tar.gz \
  --kinds deb,appimage,rpm --output /absolute/path/to/new-folder
```

This makes unsigned packages with Tauri's own bundler ([#762](https://github.com/hyungchulc/solum/issues/762)): the `.deb` and
the AppImage, and the `.rpm` when it is named. At the end it prints for each file its kind, size and SHA-256, as
[the feed](updates.md#linux) needs them. It publishes nothing.

- **Build on the oldest Ubuntu that Solum supports, 22.04.** A program that was built on a newer one asks for a newer
  glibc and does not start on the older. It needs what CI installs
  (`.github/workflows/linux-packages.yml`), and `rpm` and `cpio` to look into a `.rpm`.
- **One place for all systems.** `scripts/package-parts.mjs` has what the builds for a Mac and for Linux share: the check of
  the Tauri CLI, the archive of Node, the staging, the comparison of every file, the lock, and the search for traces. A build
  for Windows can use the same. It needs `win-x64` in `stage-node.mjs`, which comes with #757.
- **Each finished file is opened again.** Every file of `runtime` and `daemon` has to be there with the same bytes and nothing
  more, Node has to start, the `.deb` has to ask for the packages below and to have no script of its own, and everybody
  has to be able to read what is in it. In the AppImage, Node may differ from the staged one, because the tool that makes the
  AppImage may write into programs. It has to start there too.
- **Nothing of the computer that built it** ([release checklist](release-checklist.md)): no path of its home folder, of the
  checkout or of Cargo and no name of the computer is anywhere in a package, and no other home folder and no key in
  what is Solum's own. Rust would write such paths into the program, so the build gives them other names
  (`--remap-path-prefix`). The page is searched before it is packed, because it is compressed in the program.
- **What the build downloads:** the bundler gets its tools for the AppImage from the internet, and nobody here checks them
  against a checksum. That is good enough for a test, and has to be settled before an AppImage is released.
- When two builds run in one checkout, the second one stops.

**What a computer needs to run Solum:**

| | On Ubuntu | Without it |
| --- | --- | --- |
| WebKitGTK and GTK | `libwebkit2gtk-4.1-0` (2.38 or newer), `libgtk-3-0` | Solum does not start. The `.deb` brings them, the AppImage has them in it |
| The library of the tray | `libayatana-appindicator3-1` | No icon ([below](#linux-tray)). The `.deb` brings it. GNOME needs an extension as well, which Ubuntu has |
| The program that reaches the keyring | `libsecret-tools` (`secret-tool`) | Solum keeps passwords in a file that only you can read. The `.deb` brings it. With the AppImage you install it yourself |
| A keyring | GNOME Keyring, KWallet or KeePassXC. A desktop has one already, so the `.deb` does not ask for one | As above |
| FUSE 2, only for the AppImage | `libfuse2`, since 24.04 `libfuse2t64` | It does not start. `--appimage-extract-and-run` does without |

**Test packages from CI.** On GitHub under Actions, *Linux test packages*, **Run workflow** builds all three and keeps them for five
days. Then it tries the `.deb` and the AppImage on Ubuntu 22.04 and 24.04, with a virtual screen and a home folder with a
space and Korean letters (`scripts/try-linux-package.mjs`): install, start, wait until the service is ready, close the
window, see that no process is left, start again with a record there. The `.deb` is put over an older one while Solum runs, and
is removed at the end. `~/.solum` has to be there after that. The service of the app answers nobody but the app, so the
solumd of the package writes the record and reads it while the app is closed. The `.rpm` is only built and opened.
The workflow is new and **has not run yet**, so no package was started before this was written.

**An update while Solum runs** changes nothing in the running one. The next start is the new version, with the same
workspace. There is no script in the package that ends anything.

**What solumd gets of the session.** It starts with an empty environment, as on a Mac, and gets in
addition the settings that `linux_session.rs` lists: the bus of the session (without it the keyring
looks absent), the screen and the desktop (without them a sign-in cannot open a browser), the
folders for settings, the language and the proxy. `LD_LIBRARY_PATH`, `NODE_OPTIONS` and everything
else stay out. `/snap/bin` is one more place for programs.

**One Solum at a time.** The first holds a lock in `$XDG_RUNTIME_DIR` (or in a folder of its own in
`/tmp` when that is not private) and listens on a socket beside it. A second start with the same
home folder asks it to show its window and ends. While the first is ending, the second waits up to
15 seconds and then starts. The system takes the lock back when the process ends, also after a
`kill -9`. On Wayland the window comes to the front only when the desktop gave the second start a
token for that, which starts from a terminal do not have.

<a id="linux-tray"></a>**The tray.** Solum asks for the library of the icons (`libayatana-appindicator3` or
`libappindicator3`) before it makes one, because the crate for them ends the program when it is
missing. Without it Solum runs without an icon. When the window is closed, Solum asks the desktop
whether anything shows such icons (`IsStatusNotifierHostRegistered`). If so, the window hides. If
not, as on GNOME without the extension, closing it quits. Linux shows no text beside the pointer
for these icons, so the state is the first line of their menu.

**The microphone** (`linux_media.rs`, [#829](https://github.com/hyungchulc/solum/issues/829)). WebKitGTK
has no question of its own and refuses what nobody answers. So the first press that needs the
microphone, such as **Record a meeting**, opens a question of Solum: what it is for, and that the sound
stays on this computer unless you send it.

| | |
| --- | --- |
| Yes | Counts until Solum is quit. It is written nowhere. WebKitGTK remembers it for the page of this window too and does not come back to Solum, also not after a reload. |
| No, `Esc`, or two minutes without an answer | Nothing is recorded, and the page says how to try again. The next press asks again, because no settings have a place where a no could be taken back. |
| Who can get it | Only the main window, only with Solum's own page (`tauri://localhost`), and the window has to be in front for the question. On a Mac every window of Solum may listen with its own page, after macOS has allowed the microphone (`media_permissions.rs`). |
| Always refused, without a question | Camera, camera and microphone at once, the screen, the location, notifications of the page, a locked pointer, every other window and every other address. The page gets no list of the devices before the yes. |
| Frames | The page may load none from anywhere (`frame-src 'none'`). WebKitGTK does not say which frame asks, so a frame that Solum's own script wrote into its page would count as the page. Solum has none. |
| WebRTC | Stays off. |
| No microphone | "No microphone was found." There is no question then. |
| In development (`tauri dev`) | Refused as before, because the page comes from a server. |

Tried on Ubuntu 24.04 with WebKitGTK 2.52.6, a virtual screen and made-up microphones: before this change
**Record a meeting** failed with `NotAllowedError`. With it, a recording of more than ten minutes was kept with sound
all the way, and no, `Esc`, a reload during the question, another window and no microphone at all did what the table says. A real
microphone, PulseAudio or PipeWire, GNOME, KDE and Wayland were not tried.

A debug build with `SOLUM_MOCK_MICROPHONE=1` has made-up microphones that beep, for a computer that has
none. A release build does not contain this.

**Links and files.** A link opens in the browser of the desktop, and a file is saved in Downloads,
each after the same question as on a Mac.

## The microphone on Windows

Nothing of this is built or was tried. It is what the documents and the code of `wry` say:

- WebView2 [has a question of its own](https://v3.wails.io/features/windows/permissions) when the app does not
  answer, and Solum answers only on a Mac and on Linux. So a press on **Record a meeting** should open it.
- The answer is [saved in the profile by default](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2permissionrequestedeventargs3).
  It lasts beyond the next start and becomes the answer to later requests. An app can switch that off for a request
  (`SavesInProfile`), but the handler that `wry` offers cannot. So a no may also stay, and Solum has no
  place to take it back.
- Windows has [switches of its own](https://support.microsoft.com/en-US/Windows/privacy/turn-on-app-permissions-for-your-microphone-in-windows)
  under Settings → Privacy & security → Microphone, with one for desktop apps.

To be looked at on Windows: whether the question comes and what it calls Solum, what a no does after
the next start, whether camera and location are asked for too (on Linux and on a Mac they are refused), and which
error comes without a microphone.
