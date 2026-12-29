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

No Swift or Rust code in this repository calls the preflight or the writer yet. Whoever connects one has to send the field under exactly this name at all three places. The import of an existing Reprise database does not use this check, because old captures do not say whether a password field was active.

Both privacy switches belong to the policy generation: changing one invalidates a ticket that is out.

## Incognito

While Solum is [incognito](incognito.md), `shouldCapture` answers `matchedRule: "capture:incognito"`, `begin` gives no ticket and `commit` stores nothing. Nothing is counted either. The owner must stop there, before it acquires pixels or sound, and end a stream that is running. The session belongs to the policy generation, so a ticket from before it is worth nothing in it, and one that saw a session begin and end is worth nothing afterwards. The writer stays armed, so capture goes on by itself once the user has left. `repriseStatus.incognito` in `GET /api/bootstrap` says it to the app.

## Text and its places

Send the text of a frame as one string, with its lines in reading order and `\n` between them. A key that lies over several OCR blocks can only be found when they come together. Core stores no positions of blocks, and marks of a search are made from the stored text, so they fit it. If positions are ever stored, they have to be made from the text after `removeSecrets`, never from the one before it, and a block that lost text must not keep it somewhere else.

## What it does not do

This intentionally stores **text only**, with app/title/acquisition time and OCR provenance. It does not store image bytes, browser URLs, or auto-promote text to a memory page. Neither this class nor the preceding native modules claims that the app is recording; the current capture-status endpoint remains staged. The real owner transport and app lifecycle, screen image storage/retention, browser URL capture, broader active-display exclusion, actual macOS device permissions, and toolbar/Settings controls remain to be implemented and validated. #11 stays open.
