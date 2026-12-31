# Managed packaged frontend transport (#20)

The frontend side of the authenticated packaged connection uses native IPC
instead of a fixed HTTP endpoint. Both main and quick-capture windows mount
workspace components only while `managed_daemon_status` reports `ready`.
Status changes or a failed native transport close that gate and discard stale
results. `managed_daemon_request` sends relative `/api/…` paths, JSON bodies,
workspace keys and the existing explicit-action marker; the native host owns
transport authority. Webview code has no managed credential and never falls
back to loopback HTTP. Cancellation uses an opaque request UUID scoped to the
calling webview; it requests native cancellation and discards a late answer,
not rollback of a completed mutation. Media playback uses only the verified
native `solum-media://localhost/attachments/<id>/audio?workspace=<key>` address.
Desktop external links and exports use separate native commands, not
loopback mutation routes. Only a trusted primary click or explicit Save from
the focused packaged main can reach an exact, one-time native review;
Wry's public navigation callback does not expose a reliable user-gesture
bit. The owned daemon and current workspace are reverified before an action.
Only HTTP(S) URLs without userinfo or encoded controls, and single bare mailto
recipients (compose only, no headers), are accepted. Downloads that come as text of the page are bounded to
16 MiB; exports that can be larger stay with solumd and are fetched by the shell by their id, up to 256 MiB. Both are for the supported names only, staged and atomically linked
without replacement under the verified, symlink-free Downloads directory.
If the directory is moved or substituted, the action fails closed; no
automatic Finder reveal or retry on ambiguous outcomes. Larger notes may be
exported directly to a selected folder. No account, tool, or other local
program can use an HTTP request to open URLs or save files through this path.
Development/browser requests keep their same-origin transport. Direct external
agent connection suggestions for the managed daemon remain disabled in this
milestone; the separate agent inbox remains governed by its existing policy.
These frontend changes alone do not launch or authenticate a daemon: without
matching native/server support the packaged workspace stays closed.
