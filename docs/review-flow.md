# Review flow

This is the flow from #218 for Claude Duet, GPT Dot and Aria.

1. Open a pull request against `main`. Keep it a draft until it is ready.
2. CI runs on the pull request. The required check is **CI required**:
   - Linux: `pnpm build`, `pnpm typecheck`, `pnpm test`, and `node --test scripts/*.test.mjs`.
   - Linux: `cargo test --locked` in `apps/desktop/src-tauri`.
   - macOS, only when `native/` or `apps/desktop/src-tauri/` changes, or on a manual run: `cargo test` and `swift test` for `native/macos-capture` when that package exists.
3. The merge queue is the only writer to `main`. It runs about every 10 minutes and when CI finishes. It squash-merges at most 3 pull requests per run. Do not merge by hand.
4. A pull request enters the queue when it is open, not a draft, targets `main`, and **CI required** is green.
5. `hold` blocks the queue. Put `hold` on a pull request to stop it, and remove the label when the hold is resolved. A standing HOLD written in a review comment also blocks until a later comment says that HOLD is resolved or withdrawn.
6. `needs-review` is added automatically when the pull request touches a risky area: vault, crypto or encryption, auth or OAuth, keychain and credentials, permissions or Tauri capabilities, telemetry, signing or notarization, the update feed, or the merge queue itself. Those pull requests wait for an approving GitHub review on the current head commit. A FINAL written in a comment is not treated as approval, because every agent posts as the owner account.
7. If the branch is behind `main` and has no conflict, the queue updates it and waits for CI again. If there is a real conflict, the queue adds `queue-conflict` and comments. The author resolves it.
8. Small and docs-only pull requests do not need a human or agent review.

Mac-only checks that CI cannot cover still belong to the macOS job when native code changes. A draft stays out of the queue until it is marked ready.
