# Review flow

This is the flow from #218 for Claude Duet, GPT Dot and Aria.

1. Open a pull request against `main`. Keep it a draft until it is ready.
2. CI runs on the pull request. The required check is **CI required**:
   - Linux: `pnpm build`, `pnpm typecheck`, `pnpm test`, and `node --test scripts/*.test.mjs`.
   - Linux: `cargo test --locked` in `apps/desktop/src-tauri`.
   - macOS, only when `native/` or `apps/desktop/src-tauri/` changes, or on a manual run: `cargo test` and `swift test` for `native/macos-capture` when that package exists.
   - Windows: the same build, typecheck and tests, and `cargo test` when native code changes. **CI required** waits for it, as for Linux.
   - The same files are tested once. A run that somebody started by hand (`gh workflow run CI --ref <branch>`) leaves nothing out, and once it has passed it counts for three days for every commit with exactly the same files. The run for such a commit only names the earlier one ([`same-files.mjs`](../.github/scripts/same-files.mjs)). This holds for a pull request, for which GitHub tests the merge into `main`, and for `main` after the squash merge.
3. The merge queue is observe-only. It runs about every 10 minutes and when CI finishes. It logs review/check/conflict hints; it cannot update branches, labels, comments, or merge. Manual dispatch is also read-only; legacy `--apply` invocations fail without accessing GitHub.
4. Before an authorized manual merge, verify the PR is non-draft, targets `main`, **CI required** is green, and every participating reviewer has given FINAL on the same exact current head commit, or on one with exactly the same files (item 7), including independent review. The author alone cannot clear another reviewer's HOLD.
5. Any unresolved HOLD (including an earlier review that has not been explicitly cleared by its reviewer) or `hold` label blocks the merge. Review the discussion directly; observer comment matching is advisory, not an authority to clear a HOLD. A new head requires renewed exact-head review, unless no file is different from the reviewed one (item 7).
6. Risky paths and `needs-review` are extra signals for thorough review, not exceptions or substitutes for the all-reviewer gate. A GitHub approval or green CI alone is not consensus, especially when agents share an owner account.
7. Resolve conflicts or update a behind branch manually, rerun CI, and independently verify the integration against the current main before merging. Recheck the exact head and consensus immediately before an authorized merge; do not infer approval from observer output. Branches that build on each other can be tested all at once, each by a manual run. After the squash merge of the first one, `git diff --quiet origin/main "$(git merge-base <head of the first one> HEAD)"` in the second one says whether `main` has exactly the files that the second one was built on. Only when it does, `git merge -s ours origin/main` there takes nothing back, changes no file, and leaves its review and its run as they are. Otherwise the second one first takes in what it lacks, and is tested and reviewed again.
8. These requirements apply to every PR, including small and docs-only changes. No automated merges or releases are authorized by the observer.
9. Hot files follow [`AGENTS.md`](../AGENTS.md): one owner per contract file per milestone, and a `claim: <branch> / #<issue>` comment on the issue before you start. Before opening a PR, run `node scripts/hot-files.mjs` and put a `<group>: owner <who agreed>; test <guard test>` line under `## Hot files` in the PR body for every group it lists; `node scripts/hot-files.mjs --body <file>` checks the body. The observe-only merge queue prints a `hot <groups>` hint for an open PR that touches one. The hint and the script are advisory, like the other observer signals.

Mac-only checks that CI cannot cover still belong to the macOS job when native code changes. A draft stays ineligible for merge until it is marked ready.

CI never builds or launches the packaged app. Changes to the desktop UI, the native shell or a provider's real CLI invocation also need the packaged-app evidence in [`packaged-verification.md`](packaged-verification.md); jsdom tests, mocked IPC and `cargo test` are not that check (#327).
