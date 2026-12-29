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

A native launcher can opt into an attributed startup receipt by setting
`SOLUM_MANAGED_LAUNCH=1` on its own child process with stdin and stdout both
redirected to pipes. Generate 32 fresh random bytes for each launch, send their
64-character lowercase hex representation plus LF through stdin, then close
the pipe's write end. The daemon requires this exact frame and EOF within
five seconds before binding a listener or opening a workspace. It never
echoes the raw challenge. Ordinary CLI launches (without this variable) do
not read stdin.

After the listener, exclusive workspace lease, context, HTTP routes,
scheduler and channel runtime are ready, the daemon writes one line to
stdout beginning with `SOLUM_MANAGED_READY `, followed by a JSON object:

```json
{"version":1,"digest":"<SHA-256 of the 64 ASCII hex characters, not LF>","pid":123,"port":47821}
```

The launcher must drain stdout, match the exact version/digest/PID/port
against its own fresh challenge and process handle, and enforce a bounded
startup wait. It must not claim a daemon based on a log message or a
successful `/health` response alone. Failed launch, missing receipt, exited
child or inconsistent metadata is not readiness; terminate only the child
the launcher owns. This receipt attributes startup to that process, not
to another listener. It is not a credential for HTTP/MCP requests, does
not authenticate those requests, and does not supervise the child if the
launcher later exits. The native lifecycle and authentication decisions
remain separate work.

This is **not** a self-contained macOS app or distribution build. It does not
bundle Node itself, add a Tauri resource mapping, start/stop a sidecar in the
window, change the fixed daemon endpoint, or sign/notarize anything.
A future native launcher must use a verified
platform/architecture-specific Node distribution and preserve its license,
manage only its own daemon, fail safely if a port or workspace is occupied,
and handle graceful shutdown. Issue #20 remains open through native integration,
actual install, and signed/notarized build verification.
