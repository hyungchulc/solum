# Solum macOS screen OCR foundation

This is the native capture implementation lane for [issue #11](https://github.com/hyungchulc/solum/issues/11). It is a SwiftPM library, independent of Tauri, with no third-party dependencies and a macOS 14+ deployment target. The existing browser/Linux/Windows workspace remains unchanged.

## Implemented

- Reprise's on-device Vision recognition, 32-pixel tile signatures, scroll-shift carryover, changed-region rereads, full-frame fallback, wide-script hints and bounded mixed-script rereads.
- A serialized in-memory session that retains the immediately preceding allowed frame's tile signatures and text. Changing window/display, source inventory, rules, languages, crop or OCR scale clears that state. Denied frames and OCR failures clear it too.
- A fail-closed preflight for disabled capture, incomplete source inventory, unknown sources, excluded app/title, and identified notification-app candidates. A conservative post-OCR check refuses the whole result when a configured notification keyword appears.
- A non-prompting screen-recording permission preflight. This does not grant permission or present a request.
- An explicit start/pause, manual or 1–300 second periodic capture session. It allows one in-flight capture, invalidates work on policy change/pause, rechecks permission and source identity after acquisition and after OCR, and hands off only accepted in-memory frames.
- A compiled Mac ScreenCaptureKit backend for a foreground **independent window**, not the whole display. It refuses missing app/window/title/display metadata, locked/sleeping session notifications and changed context; does not fall back to a broader screenshot or request audio.

The host must supply current exclusion rules (not copied defaults) and explicit user opt-in. The backend identifies the current foreground window and uses desktopIndependentWindow to bound the acquisition scope. It revalidates captured source identity and permissions before the native call; the session rechecks after acquisition and OCR. The synchronous handoff contains pixels and accepted text in memory only. It never writes image bytes or text, indexes, logs, or makes network requests. A downstream asynchronous writer must not treat an accepted result as sufficient permission to persist: check that the generation, context, visibility inventory and exclusion rules have not changed before promotion from memory to storage. Notification detection from pixels is necessarily conservative and incomplete; the future OS capture integration must handle notification surfaces and dropped/unknown metadata separately.

## Verification

On macOS with Xcode/Swift:

```sh
swift test --package-path native/macos-capture
```

Tests generate images in memory with no screen recording or personal data. They verify geometry, scroll carryover, real Vision mixed Korean/English/Swedish text, changed-line OCR, denied-frame invalidation, opt-in, permission/rule checks, context changes, pause/cancellation, single-flight and periodic timing using an injected fake source. The ScreenCaptureKit backend is compiled, not invoked during tests. A cold first Vision request may need model initialization; these fixtures do not establish capture latency or continuous power consumption.

## Remaining #11 scope

Full active-display acquisition with verified exclusion of unrelated app/notification windows (foreground-window backend is the conservative first scope), user-facing permission/opt-in/pause wiring, generation and policy revalidation at the actual storage transaction, browser URL capture, guarded native helper transport to the daemon, One DB/media storage + full-text index, and real controlled device verification. The capture controller deliberately remains staged; this package is not registered as an active background service yet. Native tests are opt-in, so non-macOS builds do not require Apple frameworks.

## Attribution

The tile geometry and Vision recognizer, language hints and adapted synthetic fixtures originate from the user's [Reprise source](https://github.com/hyungchulc/reprise/tree/ac7fc332b4d579930fe757f8b393285ab9345fb6), MIT, copyright (c) 2026 hyungchulc. See the included LICENSE.

### Production helper containment and future authenticated session

The `solum-native-capture` executable no longer enters the old `--owned-capture-v1`
stdin/stdout protocol or instantiates any source. The separate synthetic fixture
still exercises that wire codec. Even the proposed `--owned-capture-v2` entry
returns without performing TCC checks, reading AX/window metadata or capturing
anything. The production helper is not armed or staged by this package.

The compiled helper identity preflight accepts only one build-time pin:
`SOLUM_CAPTURE_SIGNING_TEAM_ID` (Developer ID Application issuer/leaf) or the
explicit separate `SOLUM_CAPTURE_LOCAL_DEVELOPMENT_TEAM_ID` (Apple Development
issuer and both development leaf extensions, not Developer ID). Each must be
exactly ten uppercase ASCII letters/digits, mutually exclusive; missing, invalid
or conflicting configuration compiles no pin. SwiftPM converts this build-time
configuration into C constants, not runtime environment authority. Build for
each profile from a fresh isolated build directory; the native host and helper
must be built with the same owner-reviewed pin. Neither ad-hoc signing nor an
arbitrary signed caller qualifies.

The proposed direct native Rust host owns an anonymous connected AF_UNIX stream
at the child's fixed fd 3, launches the exact nested
`Contents/Helpers/solum-native-capture`, and closes all unrelated descriptors.
The helper repeats kernel peer audit-token (including PID generation) and actual
`getppid` checks, Security.framework dynamic exact host/helper role and pinned
profile checks, static outer app and nested helper verification (no networking),
canonical path binding, and then peer identity again. The old generic Node
runtime cannot be the direct parent of this contract. A socketpair-created peer
token may represent its original creator, so the host must independently verify
its *retained launched child*, not infer a child identity from the parent peer
token. The native host needs the exact child process or equivalent kernel-bound
identity and no descriptor delegation, inheritance or reconnect. Actual signed
peer identity and TCC attribution have not been exercised here.

`NativeCaptureSessionAuthority` is the inert helper-side contract for that
future mutually verified same stream. Once both live identities are established,
the helper offers one cryptographically fresh 32-byte hex nonce. The host sends
its own fresh nonce, exact 32-byte hex workspace/generation/privacy fingerprints
and a direct native user-consent acknowledgement. Domain-separated SHA-256 over
these fixed fields and NUL separators derives a session receipt, not a reusable
credential outside the private stream. The host must independently reconstruct
and validate the receipt. No renderer, generic daemon HTTP, MCP, ambient env,
settings toggle alone or prior identity diagnostic may produce this grant.

For each capture, the host and helper bind exact request IDs, current canonical
policy bytes and context digest; the helper creates a fresh acquisition challenge
with exact session, context and monotonically increasing ID. The host must obtain
the daemon's independent writer-ticket revalidation and grant this exact current
challenge. The helper may consume it once, before acquisition, repeat live
identity/policy/TCC/secure-field checks at every boundary, then consume the final
receipt only after OCR. Wrong or replayed identity/session/policy/context/ID,
expired challenge, denial, disconnect or revocation terminates the session. The
future transport must hash the *actual* parsed policy/context locally using an
agreed canonical encoding, never accept only a caller-supplied digest. The daemon
still independently checks its writer ticket and actual storage transaction. The
contract currently has no production wire adapter or source factory: the entry
point expressly returns even after identity verification. Real signed app launch,
native direct consent, same-stream transport, revocation/heartbeat during OCR,
and controlled TCC/device QA remain required for activation.
