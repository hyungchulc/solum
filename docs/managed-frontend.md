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
The window opens no second window and takes no download. A click on a link to a
web page goes to `POST /api/desktop/link`, which gives web and mail addresses to
the system, and a file that the user saves goes to `POST /api/desktop/download`,
which writes it into their downloads under a free name and shows it in the
Finder (`desktopFiles.ts`, `packages/daemon/src/desktop.ts`).
Development/browser requests keep their same-origin transport. Direct external
agent connection suggestions for the managed daemon remain disabled in this
milestone; the separate agent inbox remains governed by its existing policy.
These frontend changes alone do not launch or authenticate a daemon: without
matching native/server support the packaged workspace stays closed.
