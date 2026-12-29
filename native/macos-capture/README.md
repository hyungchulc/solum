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

The tile geometry and Vision recognizer, language hints and adapted synthetic fixtures originate from the user's [Reprise source](https://github.com/hyungchulc/reprise/tree/ac7fc332b4d579930fe757f8b393285ab9345fb6), by the same author. In Solum they are covered by the Solum License in the repository root.
