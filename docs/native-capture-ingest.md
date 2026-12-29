# Native capture: local text write boundary

Part of #11. The native foreground-window acquisition and Vision OCR work (#29/#32) must be connected to a trusted local owner before any recording is available. This slice adds the receiving side in `@solum/core`, tested with made-up window metadata and text only. No screen is acquired, no permissions are requested, and no service is started.

## Contract for the native owner

1. Explicitly start a local capture session after the user opts in. Provide a synchronous, local, fail-closed permission/session check to `NativeCaptureWriter`. `arm()` additionally checks the persisted capture preference; it does not record. Disabling the saved preference denies tickets and invalidates pending work; re-enabling within the same still-armed, permitted owner session permits new tickets. A native session stop calls pause() and requires a new arm, as does a process restart.
2. Identify the full source inventory before the native acquisition. Call `begin(context)` before acquiring pixels; only a non-null private ticket permits the attempt. Translate the Swift context's active app, bundle ID, window identity, display ID, visible apps, notification apps, window titles, and complete-inventory flag without deriving any of that metadata from recognized text. Set `secureFieldActive` as described below. Pass the excluded-app list to the Swift excludedTitles list too: a browser title such as a bank name can be excluded even when the browser is allowed. The writer bounds serialized metadata to 64 KiB.
3. Native code must still check permission and policy immediately before acquisition and after OCR. If the source changes, permission is lost, policy changes, or acquisition/OCR fails, discard the in-memory result and call `cancel(ticket)`. Pause immediately invalidates pending tickets. A native transport must keep the writer and ticket within the trusted owner; do not expose either through REST, MCP, a general command runner, or renderer-supplied claims.
4. After the native session's final checks, call `commit(ticket, sample)` with the actual source context, recognized text, and acquisition timestamp in canonical UTC ISO 8601 with three fractional-second digits (e.g. 2030-01-02T10:00:00.123Z; Swift ISO8601DateFormatter with .withFractionalSeconds). The combined title and OCR text limit is 1 MiB. A ticket is single-use, expires in five minutes, and is not recoverable after process restart. The writer rechecks the same source identity and fresh policy, including notification words in title/text. A transaction verifies the policy generation and inserts the OCR-provenance capture record; SQLite triggers invalidate tickets if relevant settings are changed and reverted between checks, even from another connection. The record is searchable through the existing local RecordSearch index. With `privacy.scrubCaptures` on, keys and passwords are taken out of title and text in memory right before the insert, and `properties.secretsRemoved` says how many.
5. Cancel or discard failed attempts instead of retrying stale tickets. If the write was rejected there is no record, index change, attachment or memory page from that attempt. No rejected content is logged by this module.

## Password fields

`secureFieldActive` must be sent three times: to the preflight `RepriseCaptureController.shouldCapture(...)`, and in the `NativeCaptureContext` of both `begin` and `commit`:

- `true` when `IsSecureEventInputEnabled()` returned true, or the focused accessibility element was an `AXSecureTextField` (role or subrole).
- `true` also when that could not be found out: no accessibility permission, a timeout, or an error. Ask with a short timeout.
- `false` only when both checks were made and said no. Anything else, also a missing field, counts as `true`.

In `begin` it is the state right before the acquisition. In `commit` it is `true` if it was so at any check since then; check again at least right after the pixels were taken, because a field can get the focus in between. While `privacy.skipSecureFields` is on, either one drops the capture whole, before anything else about it is stored: no record, title, app or time, only one more in `capture.skippedSecureFields`. The native side should then not acquire pixels at all (`begin` returns null) and log nothing about the window.

The preflight and the writer use one check, `checkSecureField` in `ingestFilter.ts`, so they cannot answer differently. A preflight without an explicit `secureFieldActive: false` is refused with `matchedRule: "secureField"`, and the owner must stop there, before it acquires pixels or sound. The preflight only answers and does not count, so an attempt that it refused is not in `capture.skippedSecureFields`. With `privacy.skipSecureFields` off, the state is not asked for: a missing one is allowed, and the exclusion rules still apply.

The owned Swift helper now carries the field in the private prepare/revalidate/commit exchange; the writer's single preflight policy is also checked by the private owner before its grant. No Rust shell or renderer endpoint is introduced. The import of an existing Reprise database does not use this check, because old captures do not say whether a password field was active.

Both privacy switches belong to the policy generation: changing one invalidates a ticket that is out.

## Text and its places

Send the text of a frame as one string, with its lines in reading order and `\n` between them. A key that lies over several OCR blocks can only be found when they come together. Core stores no positions of blocks, and marks of a search are made from the stored text, so they fit it. If positions are ever stored, they have to be made from the text after `removeSecrets`, never from the one before it, and a block that lost text must not keep it somewhere else.

## What it does not do

This intentionally stores **text only**, with app/title/acquisition time and OCR provenance. It does not store image bytes, browser URLs, or auto-promote text to a memory page. Neither this class nor the preceding native modules claims that the app is recording; the current capture-status endpoint remains staged. A real private owner transport is implemented below, but no production helper launch, signed parent identity, periodic runtime registration, screen image storage/retention, browser URL capture, broader active-display exclusion, actual macOS device permissions, or toolbar/Settings controls are wired/verified yet. #11 stays open.


## Owned transport foundation

The daemon's internal `NativeCaptureOwner` starts one child executable over inherited anonymous stdin/stdout pipes only after its own explicit `arm()` call and persisted opt-in. A fixed, verified bundle-resource directory can supply the fixed filename `solum-native-capture`; do not call this factory with renderer input, arbitrary PATH commands or user-supplied paths. No HTTP, MCP, generic writer command, network socket, or child credential inheritance exists. The child emits only typed bounded JSON, never images. Stderr is discarded, malformed/unexpected packets and timeout/exit invalidate and kill only the owned child. No capture is automatically started.

1. Status verifies the helper's current local OS permission without prompting. Prepare takes fresh daemon policy and sends complete actual metadata and secure-field state; no pixels yet.
2. Daemon derives a private writer ticket; the ticket is not exposed to the helper. The helper reselects the exact window, checks policy/permission/secure input, then asks for a final grant immediately before the OS call. The writer revalidates source identity, secure field, settings generation and permission without consuming the ticket.
3. The native owner checks the OS context/secure state again after the grant, immediately after pixels, after OCR, and before returning only text and UTC timestamp. Any change drops the sample whole and resets its OCR cache. The daemon consumes the ticket only after a grant and validates the final policy transaction, then writes text into One DB. No rejected content is logged.

The real secure-field probe calls Carbon secure input and checks only the focused AX element role/subrole with a 150ms timeout per query. No AX permission is requested or control value read. An unavailable, unsupported or ambiguous role/subrole is unknown and therefore blocked when skip-secure-fields is enabled. This may conservatively skip some ordinary controls; actual accessibility/TCC behavior requires device QA. Foreground-window-only ScreenCaptureKit filtering remains deliberately narrower than Reprise's full-display capture (Reprise source ac7fc332b4d579930fe757f8b393285ab9345fb6, CaptureEngine.swift). Browser URLs and whole-display parity remain separate.

The production helper is not staged or launched by Solum yet. Before enabling it, bind the bundled helper to the signed managed app/daemon launch identity, verify TCC attribution and permissions on the actual package, and wire explicit user start/pause plus workspace teardown. An arbitrary local user process running a standalone executable is not a proven managed app identity; this draft must not be treated as the production capture activation. The test-only NativeCaptureFixture target draws synthetic text in CoreGraphics, runs Vision through the same wire protocol, and can be passed to the daemon regression via SOLUM_SYNTHETIC_SWIFT_FIXTURE. It must never be included in a distributable bundle.
