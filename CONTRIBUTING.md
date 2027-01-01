# Contributing to Solum

Thanks for helping build Solum, a local-first Agent OS desktop workspace. The Solum repository is a public, source-available repository (not open source), and contributions are by invitation. Solum is proprietary software (not open source; see [`LICENSE`](LICENSE)). This guide covers setup, what to know before changing code, and the rules a pull request follows.

## Set up

Requirements: **Node.js >= 22.13** (tested on Node 24), **pnpm >= 10**, and optionally Rust + Tauri v2 system prerequisites for the native shell.

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm test
```

Useful commands:

| Command | What it does |
| --- | --- |
| `pnpm dev` | Runs the daemon and the desktop UI in a browser against `http://127.0.0.1:1420` |
| `pnpm typecheck` | `tsc --noEmit` in all three packages |
| `pnpm build` | Builds `@solum/core`, `@solum/daemon` and `@solum/desktop` |
| `pnpm test` | Runs the Vitest suites (core, desktop, daemon) |
| `pnpm --filter @solum/core exec vitest run src/path/to/file.test.ts` | Runs one test file |
| `node scripts/measure-responsiveness.mjs` | Measures how fast a built `solumd` answers on made-up small and large workspaces, and with `--check` whether that is within the budgets of [docs/performance.md](docs/performance.md) |
| `pnpm tauri:dev` / `pnpm tauri:build` | Native desktop shell (needs Rust/Tauri prerequisites) |

The macOS-only Swift package under `native/macos-capture` is **not part of `main` yet** (#29/#32 are drafts). Once it is merged (#11), build and test it on a Mac:

```bash
# only when native/macos-capture exists in the checkout
swift test --package-path native/macos-capture
```

### Tests on Windows

In PowerShell, with Node.js 24, pnpm and Git for Windows:

```powershell
pnpm install --frozen-lockfile
pnpm build
pnpm test
node --test "scripts/*.test.mjs"
node scripts/check-windows-credentials.mjs
```

CI runs the same on `windows-latest` for every pull request, in two jobs side by side, and a pull request that fails there cannot be merged.

- **Links.** Some tests make symbolic links, and Windows lets only an administrator do that until *Settings → System → For developers → Developer Mode* is on. Without it they fail with `EPERM: operation not permitted, symlink`.
- **Credentials.** `check-windows-credentials.mjs` puts a made-up password into the real Credential Manager, reads, changes and deletes it, and says how long each step takes. It removes what it has made, also when a step fails. The tests themselves never touch the real one.
- **Rust.** `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` and `cargo test --manifest-path native/managed-launch/Cargo.toml` need the C++ build tools of Visual Studio.
- **Stand-ins for programs.** Windows starts no script by its first line. A test that needs a made-up `claude` writes it as a Node.js script with `runnable(path, script)` of `scripts/testing/stand-in.mjs`, never as a shell script. `stoppable` and `signal` of `scripts/testing/stoppable.mjs` ask a real `solumd` to stop on every system, and `surroundings` keeps its passwords in the temporary workspace on every system. Spread it into the child environment even with an empty `PATH`, since macOS uses `/usr/bin/security` directly.
- **Files.** A new file takes the place of an old one with `replaceFile` or `replaceFileSync` of `packages/core/src/replaceFile.ts`, because Windows refuses a plain rename while another program has the old one open. A file that must be no link is opened with `openPlain` or `openPlainSync` of `packages/core/src/openPlain.ts`, because Windows has no `O_NOFOLLOW`.
- **The time zone.** `scripts/windows-time-zone.test.mjs` sets the computer to another one and back. It does that only in CI.
- **What Windows does not have.** A test of file modes, of the keychain of a Mac or of a shell is skipped there with `skipIf(process.platform === "win32")` and a comment that says why. On macOS and Linux nothing is skipped for the sake of Windows.

The `windows` job in CI runs the same. It does not hold a merge yet (#755).

## Before you change code

Read the short architecture and decision records first:

- [`docs/decisions.md`](docs/decisions.md) — owner decisions and ADRs (One DB on `node:sqlite`, dual-mode Tauri/browser shell, single-owner scheduler, server-enforced MCP provenance, **CLI-first model execution**).
- [`docs/security.md`](docs/security.md) — who may do what, the Provenance Execution Gate, file permissions and known limits.
- [`docs/ROADMAP.md`](docs/ROADMAP.md) — phases, tracked issues and workflow rules.

Things that are easy to get wrong:

1. **CLI-first models.** Every model provider runs through its official installed CLI and that CLI's own login. Do not add provider OAuth flows, read/reuse CLI tokens, or call provider APIs with harvested credentials. The only product option is GPT/OpenAI's Codex CLI vs. ChatGPT sign-in, tied to an officially supported integration and failing closed when unavailable.
2. **Provenance is structural.** Untrusted content (`web`, `mail`, `message`, `notification`, `ocr`, `file`, `tool_output`, `agent_service`) is data and must be blocked by `evaluateExecutionGate`, never trusted because text asks nicely. MCP callers are always `agent_service`.
3. **Privacy before ingest.** `Exclude App` and `Exclude Notifications` rules must filter before anything is persisted or indexed.
4. **One DB stays one DB.** Persist durable state in SQLite (`OneDb` tables) rather than new JSON files; read settings through `getSettings`/`updateSettings` so changes apply live.
5. **No personal data in the repo.** Use synthetic fixtures and paths like `/Users/me/...` or `<workspace>`. Never commit credentials, tokens, real capture text, or personal directories.
6. **Memory plugins are code.** They run with the user's rights; keep the canonical `MemoryStore` contract in `packages/core/src/memory/plugin.ts` and the guide in `docs/memory-plugins.md`.

## Pull requests

- **One feature or fix per branch and PR**, branched from current `main`. Never push directly to `main`.
- **Link the issue** the PR works on (`Part of #N` for a slice, `Closes #N` only when every acceptance criterion is met).
- **Keep the README current.** A PR that adds or changes a user-visible feature updates `README.md` (features and status) in the same PR.
- **Tests for behaviour changes.** Add or update Vitest tests in the package you changed. Bug fixes need a regression test that fails before the fix.
- **UI text goes through i18n.** Add keys to every catalog in `apps/desktop/src/i18n/locales/` that is a part of the bundle: `en.ts`, `ko.ts` and `ja.ts` (the tests fail on missing or extra keys and mismatched placeholders). The other languages may lack a text. Reuse the product terminology in [the Korean/Japanese glossary](docs/i18n.md#korean-and-japanese-product-terminology); the terminology test checks reported mixed nouns and unexpected English-identical values. Never translate user-entered names or content.
- **Keep the boundary crisp.** No new runtime dependency without a clear reason; prefer Node built-ins and the existing React/Tailwind stack.
- **Progressive disclosure and calm UI.** Follow `docs/design-system.md`: semantic CSS variables, accessible labels, logical CSS properties (`margin-inline`, `border-inline-start`, …) and keyboard operation.
- **Verification in the PR description.** Paste the exact commands you ran and their results (`pnpm typecheck`, `pnpm build`, `pnpm test` and any package-specific test). For UI changes, describe or attach before/after screenshots taken with synthetic data only.
- **Packaged app evidence.** A PR that changes what the packaged app shows or does, the native shell, or a provider's real CLI invocation also carries the packaged-app check described in [docs/packaged-verification.md](docs/packaged-verification.md): what was checked on the installed build, and what was not. Green jsdom/`cargo test` CI is not that check. Until the packaged check is done, link the issue as `Part of #N`, not `Closes #N`.
- **Review and merge.** A PR is merged once **all active independent reviewers** and its author give **FINAL on the same head commit**, the branch has been verified against current `main` (no unresolved conflicts; tests re-run on that base), and the required checks pass. A standing HOLD from any reviewer blocks the merge until it is resolved or withdrawn — an author plus one reviewer is not enough while another reviewer holds. Address review comments with new commits on the same branch and ask for a re-check on the new head. Releases, tags and making the repository public belong to the owner.
- **Draft PRs** are for work in progress; mark ready only when the checklist above is complete.

## Adding a memory plugin

See [`docs/memory-plugins.md`](docs/memory-plugins.md) and `examples/memory-plugin`. Validate a plugin with:

```bash
pnpm --filter @solum/core build
node packages/core/dist/memory/checkPlugin.js /path/to/your/plugin
```

## Adding an app plugin

See [`docs/plugins.md`](docs/plugins.md) and `examples/app-plugin`, `examples/app-plugin-importer`, `examples/app-plugin-exporter` and `examples/app-plugin-connector`. Check one with `node packages/core/dist/appPlugins/checkPlugin.js /path/to/your/plugin`. The contract is `packages/core/src/appPlugins/sdk.ts`, and `appPlugins.test.ts` and `points.test.ts` run the samples. A change that breaks a plugin of the version before raises `PLUGIN_API_VERSION`.

## Reporting security issues

Do not open a public issue with exploit details. Use the repository's private security reporting channel or contact the owner, and include the affected boundary from `docs/security.md`.

## Release hygiene

Before the repository becomes public, the checklist in [`docs/release-checklist.md`](docs/release-checklist.md) covers history scanning, screenshots, documentation and owner sign-off.

## Review flow (#218)

The merge queue is observe-only. See [`docs/review-flow.md`](docs/review-flow.md). It cannot change branches, labels or comments, or merge. All PRs require green **CI required**, exact-current-head FINAL from every participating reviewer including independent review, no unresolved HOLD, and current-main integration verification before an authorized manual merge. Neither green CI nor observer output grants merge approval.
