# Managed daemon receipt matcher

This small, independent Rust library implements the launcher side of the
opt-in protocol documented in [daemon packaging](../../docs/daemon-packaging.md).
It is not yet linked into the Tauri app and does not start a process.

The future launcher must:

1. Generate a new `LaunchChallenge` for each launch (OS randomness, failure
   stops that launch). Start only its own child with `SOLUM_MANAGED_LAUNCH=1`,
   redirected stdin/stdout, and the intended port. Send `challenge.frame()`
   and close stdin, as required by the daemon's five-second challenge deadline.
2. Consume the challenge with `expect_receipt(child.id(), requested_port)`.
   Feed only that child's stdout bytes to the matcher, and report EOF via
   `end()`. The parser limits pre-match output to 64 KiB and each line
   to 4096 bytes, so never retains unbounded startup logs. It matches a
   newline-terminated v1 receipt against the SHA-256 of the 64 ASCII
   hexadecimal bytes (not the newline), child PID and port. Invalid
   receipts are terminal; regular stdout lines are not proof of readiness.
3. Separately enforce a startup deadline (the matcher intentionally owns
   no clock or I/O), and verify that the very same child handle is still
   running before accepting `Matched`. Continue draining stdout/stderr
   even after matching. EOF, early child exit, pipe error, timeout or a
   matcher error means failure, and cleanup may terminate only the owned
   child. `Matched` describes a receipt, not live service health.

Use one challenge once; never log it. No receipt claims HTTP authentication,
ongoing supervision, resource integrity, installation or signing. Those
remain separate integration work under #20.

Test the pure protocol implementation without Tauri, a live daemon, app
permissions or a real workspace:

```sh
cargo test --manifest-path native/managed-launch/Cargo.toml --locked
```
