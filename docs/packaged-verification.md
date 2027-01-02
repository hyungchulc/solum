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
| #479 | Quick Ask and Timeline with a daemon that answers everything | The native list of what their window may ask was not kept up, and one refusal closed the window |
| #479 | Dropping files on Home and One DB in jsdom | The window took every drop for itself, so no file reached the page |

`apps/desktop/src/packagedApp.test.tsx` and `overlayRequests.test.tsx` read both sides of what can drift like this: the commands and
events, the rights of each window, what a window may ask of `solumd`, and what the native side says of one request that failed. They
do not replace a look at the packaged app.

Green CI is necessary. It does not say the packaged app works.

`scripts/mac-app.test.mjs` compares what can be compared without a Mac: each command that a page calls with the Rust command of that name and what
it takes, each API of macOS with its text in `Info.plist` and its entitlement, and how the windows are set up. Add to it when a fault of this kind
is found.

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

A slice that changes the UI or the native shell is not merged ahead of this evidence. If the packaged check
cannot be done before merge, the only changes that may go on are genuinely non-UI, non-native logic covered
directly by tests, or a change the owner explicitly exempts. Green CI, strict types, a jsdom test or a
sibling PR's verification is not that exemption.

Use a disposable workspace with synthetic data only. Never attach personal screenshots, workspaces, tokens or
logs.

## What goes in the PR description

- **Checked in the packaged app:** the build (commit, version, architecture), the steps and what was seen.
  Every UI PR carries before/after screenshots from the packaged app with synthetic data — in wide and
  narrow (for example 1360×860 and 980×640), light and dark, and EN and KO (all three axes are part of
  the matrix for every UI PR, not only when strings changed). A Linux/Chromium screenshot, mocked IPC and a jsdom test
  are supporting evidence, not the packaged check.
- **Not checked:** say exactly what could not be verified (for example on a Linux machine: the menu bar icon,
  OS notification delivery, a native window drag) and state why.
- **Issue link:** while any acceptance criterion is only met after the packaged check, link the issue as
  `Part of #N`, not `Closes #N` ([CONTRIBUTING](../CONTRIBUTING.md#pull-requests)). Close it only when every
  criterion has been checked, or when the owner accepts the remaining item as it is.

A slice that is merged without its packaged verification stays open on its issue and belongs in the next
dogfood sweep. Do not report a feature as done while its issue is still open for this reason.

## Model providers

A provider may be listed as supported — and its issue closed as done — only when every step below is shown.
A successful mock, fixture or unit test is none of them. Record the CLI version, help excerpt and a
synthetic prompt answer in the PR; leave out account names and tokens.

1. **Unavailable.** When the command is not found on the login-shell `PATH` a Finder/Dock-launched app gets
   (for example `~/.grok/bin`, `~/.local/bin`, Homebrew's `bin`), the provider says the command is
   unavailable.
2. **Compatible help.** The installed CLI's own `--help` (or equivalent) advertises the non-interactive
   mode, output format, model selection and the isolation controls Solum relies on. A CLI whose help lacks
   the required controls is not compatible: it stays unsupported and no prompt is sent to it (for example
   the installed Grok CLI 1.0.52 lacks the no-memory/no-auto-update flags and `whoami` status Solum needs).
   Do not drop those controls or start a login/relay just to get an answer.
3. **Signed in.** The CLI's own sign-in check reports a signed-in account, through that CLI's own login
   only. Solum does not add provider OAuth, read CLI tokens or start a login to make a check pass.
4. **Actual isolated reply.** One synthetic prompt gets a real answer through the CLI with the documented
   non-interactive flags and the isolation/consent rules it offers (tools, subagents, memory and web search
   off; tool classes denied where the CLI documents that). A real reply without verified isolation and
   consent is not enough to advertise support.
5. **Quota provenance.** Usage and limits are shown as *reported* only when the CLI itself reported them;
   otherwise they are labelled estimated or unknown, never presented as reported.

The CLI-first rule in [decisions.md](decisions.md) applies to verification too.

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
  the Finder-launched `PATH`; Quota, memory and the default web search behave as Settings says.
- [ ] In Home and in Quick Ask the menus for the provider, its model and the thinking open beside their button and inside the
  window. Letters, arrows, **Return** and **Esc** work in them, the button has the focus again afterwards, VoiceOver reads the
  name and the value of each button, and beside each signed-in program stands what is left of its plan.
- [ ] One DB Board drag-and-drop moves a card and persists across a reload.
- [ ] A file and a folder dropped from Finder on the message in Home and on the bar in One DB are added. One that is dropped
  anywhere else does nothing, and Solum stays where it is.
- [ ] With system notifications on and the window closed to the menu bar for twenty minutes, a task that is due then is told in time.
- [ ] Closed from full screen, the window goes and leaves no black screen behind.
- [ ] In a signed build, **Allow on Mac** in Connections and the first recording each bring the question of macOS.
- [ ] The Notices popover renders above the inspector; the system-notification switch is off by default and,
  once enabled, delivers generic text and a click opens the notices list with the window in front.
- [ ] Settings, One DB, Memory, Scheduler, Security and quick capture open with zero console/CSP errors and
  no horizontal overflow or clipped text.
- [ ] The quick-capture shortcut opens the window over other apps; Enter saves to One DB.
- [ ] With **In every app** on beside **Live captions** in Settings → Shortcuts, open captions show above another app, on every Space and
  above a full-screen app, without taking its keys; see the list in [native-captions.md](native-captions.md).
- [ ] After the shortcut of the Timeline the first picture comes without a black moment and fills the display below the menu bar,
  the picture goes through the layer at the bottom and is blurred towards the edge, the rail shows the icons of macOS, and
  VoiceOver reads it as a slider; see [native-timeline.md](native-timeline.md).
- [ ] The first press for Timeline, Quick Ask or Draw and ask after the start is as quick as the next ones: the native log says
  `warm=true` for it.
- [ ] `Control+Shift+X` over another app, over a full-screen app, on a second display and with Solum itself in front: nothing on
  the screen moves or flickers, one can draw at once, and `first_paint_ms` in the native log is under 300. The question takes
  the keys and the microphone, an excluded app and a password field say why there is no picture, and after `Esc` the app from
  before has the focus again.
- [ ] "How does this work?" about a part of a real page there: the first word comes within about 3 s and the drawing begins within
  about 5 s, stroke by stroke and in colours, no name lies on a line or on another name, and the recording of the screen goes on
  behind it. "Which part is the …?" draws on the page itself, and the card covers no name.
- [ ] In Quick Ask and over the Timeline, **Attach files** opens the window of macOS and the overlay stays open behind it and
  has the keys again after it; `Cmd+V` takes a screenshot and files that were copied in the Finder; a photo of a phone, a PDF
  and a voice memo are read, and the answer is about what is in them. The voice memo is written down in its own language with
  **Automatic**, in an app of another language, and so is what is said into the microphone of a message.
- [ ] **Add a recording** in Meetings with a voice memo and with a film of a phone: the meeting begins when it was recorded, can
  be played, and gets its transcript and summary by itself.
- [ ] Timeline opens (full-screen where implemented); meeting recording, live captions and playback work
  where the platform supports them, and unsupported platforms say so instead of crashing.
- [ ] A workspace backup is written and restore lists it; the logged-in keychain items work after a restart.
- [ ] With a messenger or calendar connected and the login keychain locked (**Keychain Access → File → Lock Keychain
  "login"**, or `security lock-keychain`), a fresh launch shows one question of macOS at most and one notice, "Solum
  cannot read its saved passwords". The window goes on answering meanwhile, the dashboard opens, and a chat with a
  signed-in CLI gets its answer. After **Cancel** no second question comes within ten minutes. **Try again** brings it
  back once, and after the right password the notice goes and the messenger works without connecting it anew (#749).

## Required CI stays necessary

This gate is in addition to, not instead of, the required CI checks: **`CI required`** on the public
GitHub-hosted `ubuntu-latest` / `macos-latest` runners, green on the exact current head. The observe-only
merge queue cannot update branches, apply, merge or release, and no observer output grants approval.

This page documents the gate. It does not complete #327: #327 closes only when the integrated packaged
sweep has actually been run on the exact candidate and its results are recorded — a merged document, green
CI or a list of passing unit tests is not that sweep.

## Related

- [`CONTRIBUTING.md`](../CONTRIBUTING.md) — PR rules, verification and issue linking.
- [`review-flow.md`](review-flow.md) — required checks and reviews.
- [`release-checklist.md`](release-checklist.md) — the exact release candidate, signing, CSP QA and owner
  sign-off.
- [`design-system.md`](design-system.md) — the layouts and states a screenshot is expected to show.
