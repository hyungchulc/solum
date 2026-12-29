# Packaged app verification gate (#327)

Solum ships as a packaged Tauri app. Most of what breaks in that app passes CI: the Linux job runs Vitest in
jsdom and `cargo test`; the macOS job runs `cargo test` and `swift test` only when `native/` or
`apps/desktop/src-tauri/` changes; neither runs `tauri build` nor launches the app. jsdom has no WKWebView, no
Tauri window, no capability check and no layout, and a mocked provider is not the installed CLI.

This gate exists because of #327. These defects were green in CI and broken in `/Applications/Solum.app`:

| Issue | What was green in CI | What broke in the packaged Mac app |
| --- | --- | --- |
| #316 | String grep for `data-tauri-drag-region` | `core:window:allow-start-dragging` was missing; the window could not be moved |
| #318 | `card.draggable === true` in jsdom | Tauri's `dragDropEnabled` swallowed HTML5 drag events on the Board |
| #325 | `.notice-panel` rendered in jsdom | The toolbar's `backdrop-filter` trapped it under the inspector and page buttons |
| #323 | A test asserted Grok was "cannot use it yet" | Installed `grok` and `agy` were shown as unusable although they were signed in |

Green CI is necessary. It does not say the packaged app works.

## When the packaged app must be checked

Before a PR is merged, check the packaged app (a debug or release `.app` built from the PR's head; see
[`daemon-packaging.md`](daemon-packaging.md) and `scripts/build-mac-local.mjs`) when the PR changes:

- what the desktop window shows or does: `apps/desktop/src/**` UI or client code;
- the native shell: `apps/desktop/src-tauri/**` (Rust, capabilities, `tauri.conf.json`, CSP, bundles) or
  `native/**`;
- anything that only exists in the installed app: the managed daemon connection, the login keychain, system
  notifications, global shortcuts/quick capture, the menu bar and tray, packaged media playback;
- a model provider's real invocation (see below).

A change limited to libraries and logic that the tests exercise directly (core/daemon algorithms, storage,
parsers) does not need the packaged app; say in the PR that it is not user-visible in the packaged app and
what test covers it. When in doubt, check the view that uses it.

Use a disposable workspace with synthetic data only. Never attach personal screenshots, workspaces, tokens or
logs.

## What goes in the PR description

- **Checked in the packaged app:** the build (commit, version, architecture), the steps and what was seen.
  For UI changes, before/after screenshots from the packaged app with synthetic data — wide and narrow
  (for example 1360×860 and 980×640), light and dark, and EN and KO when strings changed. A Linux/Chromium
  screenshot, mocked IPC and a jsdom test are supporting evidence, not the packaged check.
- **Not checked:** say exactly what could not be verified (for example on a Linux machine: the menu bar icon,
  OS notification delivery, a native window drag) and state why.
- **Issue link:** while any acceptance criterion is only met after the packaged check, link the issue as
  `Part of #N`, not `Closes #N` ([CONTRIBUTING](../CONTRIBUTING.md#pull-requests)). Close it only when every
  criterion has been checked, or when the owner accepts the remaining item as it is.

A slice that is merged without its packaged verification stays open on its issue and belongs in the next
dogfood sweep. Do not report a feature as done while its issue is still open for this reason.

## Model providers

- A provider may be listed as supported, or an issue closed as done, only when it has answered through its
  own installed CLI with the login-shell `PATH` a Finder/Dock-launched app gets (for example
  `~/.grok/bin`, `~/.local/bin`, Homebrew's `bin`). A mock, a fixture or a unit test is not that proof.
- A provider that is still in `UNSUPPORTED` in `packages/core/src/models/providers.ts` is not supported, and
  no Claude/Grok/Codex/Gemini credential is read or login started to make a check pass. The CLI-first rule
  in [decisions.md](decisions.md) applies to verification too.
- Record the CLI version and the answer in the PR with a synthetic prompt. Leave out account names and
  tokens.

## One integration owner per milestone

Parallel slices can be written and merged on their own issues. For each milestone (for example "usable on
Mac"), one integration owner owns the vertical flow: verifies the slices in the installed app, runs the
dogfood sweep below on the exact candidate, and hands the build over. A slice's author saying "unit tests
pass" is not the handoff check.

## Dogfood sweep before a build handoff

Run on the exact packaged candidate with a disposable workspace and synthetic data. Record for each item
whether it passed and on which build; anything not checked is left unchecked.

- [ ] Fresh launch: Setup opens by itself; finishing it leaves Home with an AI that can answer.
- [ ] The window drags from the toolbar, resizes between 980×640 and 1440×900, and the sidebar, canvas and
  inspector scroll independently (no page-level rubber band).
- [ ] App icon and menu bar icon are visible; closing the window hides it while the menu bar icon stays and
  **Quit Solum** exits; the tray menu shows the live state.
- [ ] A real chat turn succeeds with each installed CLI (Claude, Codex, Grok, Antigravity when present) using
  the Finder-launched `PATH`; Auto routing, memory and the default web search behave as Settings says.
- [ ] One DB Board drag-and-drop moves a card and persists across a reload.
- [ ] The Notices popover renders above the inspector; the system-notification switch is off by default and,
  once enabled, delivers generic text and a click opens the notices list with the window in front.
- [ ] Settings, One DB, Memory, Scheduler, Security and quick capture open with zero console/CSP errors and
  no horizontal overflow or clipped text.
- [ ] The quick-capture shortcut opens the window over other apps; Enter saves to One DB.
- [ ] Timeline opens (full-screen where implemented); meeting recording, live captions and playback work
  where the platform supports them, and unsupported platforms say so instead of crashing.
- [ ] A workspace backup is written and restore lists it; the logged-in keychain items work after a restart.

## Related

- [`CONTRIBUTING.md`](../CONTRIBUTING.md) — PR rules, verification and issue linking.
- [`review-flow.md`](review-flow.md) — required checks and reviews.
- [`release-checklist.md`](release-checklist.md) — the exact release candidate, signing, CSP QA and owner
  sign-off.
- [`design-system.md`](design-system.md) — the layouts and states a screenshot is expected to show.
