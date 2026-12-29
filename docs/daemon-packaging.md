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
node --test scripts/stage-daemon.test.mjs scripts/daemon-ownership.test.mjs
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
- `node_modules/@solum/core/dist/` and minimal runtime package metadata;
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

## Pinned Node runtime for macOS

Do not copy Node from Homebrew or depend on the user's PATH: those executables
may refer to other files in a developer's installation. The staging tool takes
a locally supplied, official Node.js 24 LTS archive for `darwin-arm64` or
`darwin-x64`, pinned to Node **v24.24.0** (the December 2026 security release).
It checks the exact archive size and SHA-256 before unpacking only the
`bin/node` executable and `LICENSE` into a new resource directory. It also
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
hashes and sizes for both targets, update the pins together, and repeat the
native smoke tests. Do not accept an unpinned archive or quietly fall back to a
system Node. No release key, archive or executable needs to be committed.

For example, on a macOS build host, using the archive from
`https://nodejs.org/dist/v24.24.0/`:

```sh
node scripts/stage-node.mjs darwin-arm64 \
  /absolute/path/to/node-v24.24.0-darwin-arm64.tar.gz \
  /absolute/path/to/new-node-resource
# For Intel, use darwin-x64 and the corresponding signed archive.
node --test scripts/stage-node.test.mjs
```

All output paths must be new. The input must be a regular file, not a symlink,
and its bytes must match the pinned archive. Extraction uses the host's
`/usr/bin/tar` and fixed member names, not arbitrary archive paths. The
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
