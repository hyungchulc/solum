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

In `begin` it is the state right before the acquisition. In `commit` it is `true` if it was so at any check since then; check again at least right after the pixels were taken, because a field can get the focus in between. In the owned native path, either one drops the capture whole regardless of the legacy privacy switch, before anything else about it is stored: no record, title, app or time, only one more in `capture.skippedSecureFields`. The native side should then not acquire pixels at all (`begin` returns null) and log nothing about the window.

The legacy import/preflight and writer share `checkSecureField`; the owned native transport additionally requires secure-field clear at every stage regardless of the legacy configuration. A preflight without an explicit `secureFieldActive: false` is refused with `matchedRule: "secureField"`, and the owner must stop there, before it acquires pixels or sound. The preflight only answers and does not count, so an attempt that it refused is not in `capture.skippedSecureFields`. The legacy non-native preflight may allow missing state with `privacy.skipSecureFields` off; the owned native helper and its dedicated writer never do.

The owned Swift helper now carries the field in the private prepare/revalidate/commit exchange; the writer's single preflight policy is also checked by the private owner before its grant. No Rust shell or renderer endpoint is introduced. The import of an existing Reprise database does not use this check, because old captures do not say whether a password field was active.

Both privacy switches belong to the policy generation: changing one invalidates a ticket that is out.

## Incognito

While Solum is [incognito](incognito.md), `shouldCapture` answers `matchedRule: "capture:incognito"`, `begin` gives no ticket and `commit` stores nothing. Nothing is counted either. The owner must stop there, before it acquires pixels or sound, and end a stream that is running. The session belongs to the policy generation, so a ticket from before it is worth nothing in it, and one that saw a session begin and end is worth nothing afterwards. The writer stays armed, so capture goes on by itself once the user has left. `repriseStatus.incognito` in `GET /api/bootstrap` says it to the app.

## Text and its places

Send the text of a frame as one string, with its lines in reading order and `\n` between them. A key that lies over several OCR blocks can only be found when they come together. Core stores no positions of blocks, and marks of a search are made from the stored text, so they fit it. If positions are ever stored, they have to be made from the text after `removeSecrets`, never from the one before it, and a block that lost text must not keep it somewhere else.

## What it does not do

This intentionally stores **text only**, with app/title/acquisition time and OCR provenance. It does not store image bytes, browser URLs, or auto-promote text to a memory page. Neither this class nor the preceding native modules claims that the app is recording; the current capture-status endpoint remains staged. A real private owner transport is implemented below, but no production helper launch, signed parent identity, production runtime activation, screen image storage/retention, browser URL capture, broader active-display exclusion, actual macOS device permissions, or toolbar/Settings controls are wired/verified yet. #11 stays open.


## Owned transport foundation

The daemon's internal `NativeCaptureOwner` starts one child executable over inherited anonymous stdin/stdout pipes only after its own explicit `arm()` call and persisted opt-in. A fixed, verified bundle-resource directory can supply the fixed filename `solum-native-capture`; do not call this factory with renderer input, arbitrary PATH commands or user-supplied paths. No HTTP, MCP, generic writer command, network socket, or child credential inheritance exists. The child emits only typed bounded JSON, never images. Stderr is discarded, malformed/unexpected packets and timeout/exit invalidate and kill only the owned child. No capture is automatically started.

1. Status verifies the helper's current local OS permission without prompting. Prepare takes fresh daemon policy and sends complete actual metadata and secure-field state; no pixels yet.
2. Daemon derives a private writer ticket; the ticket is not exposed to the helper. The helper reselects the exact window, checks policy/permission/secure input, then asks for a final grant immediately before the OS call. The writer revalidates source identity, secure field, settings generation and permission without consuming the ticket.
3. The native owner checks the OS context/secure state again after the grant, immediately after pixels, after OCR, and before returning only text and UTC timestamp. Any change drops the sample whole and resets its OCR cache. The daemon consumes the ticket only after a grant and validates the final policy transaction, then writes text into One DB. No rejected content is logged.

The real secure-field probe calls Carbon secure input and checks only the focused AX element role/subrole with a 150ms timeout per query. No AX permission is requested or control value read. An unavailable, unsupported, unexpected or ambiguous role/subrole is unknown (only conservative recognized AX role/subrole names establish clear state) and therefore blocked in the native owned path even with the legacy switch disabled. This may conservatively skip some ordinary controls; actual accessibility/TCC behavior requires device QA. Foreground-window-only ScreenCaptureKit filtering remains deliberately narrower than Reprise's full-display capture (Reprise source ac7fc332b4d579930fe757f8b393285ab9345fb6, CaptureEngine.swift). Browser URLs and whole-display parity remain separate.

The production helper is not staged or launched by Solum yet. Before enabling it, bind the bundled helper to the signed managed app/daemon launch identity, verify TCC attribution and permissions on the actual package, and wire explicit user start/pause plus workspace teardown. An arbitrary local user process running a standalone executable is not a proven managed app identity; this draft must not be treated as the production capture activation. The test-only NativeCaptureFixture target emits a deterministic typed synthetic Swift payload through the same real wire protocol, and can be passed to the daemon regression via SOLUM_SYNTHETIC_SWIFT_FIXTURE. It must never be included in a distributable bundle. Swift lifecycle tests independently exercise actual Vision on generated pixels. An attempted full standalone generated-image Vision→daemon pass stalled in AppleNeuralEngine's compiler XPC on this Mac, including a CPU-stage attempt; the owner fails closed on timeout. This remains a packaged-helper QA risk, not a claimed end-to-end Vision result.


## Process-local lifecycle and production identity gate

The internal daemon context now owns an inert `NativeCaptureRuntime`. A saved Reprise capture preference alone never creates a child, timer, permission prompt or recording. The runtime has an explicit internal arm operation only; the production context does not supply a capture authority or helper factory and thus cannot arm. No generic REST/MCP writer or control route and no renderer-accessible native capture command are introduced. Settings reconciliation may only revoke a grant, not create one. The process-local grant binds the current workspace identity, verified host authority and exact privacy/interval fingerprint. A change, permission loss, stop or uncertain child blocks that generation; the writer additionally rechecks DB policy generation through the final transaction. One attempt finishes before the next bounded interval. Shutdown invalidates its generation, cancels the timer, kills only the owned child and awaits the owned attempt before closing the database. Synthetic runtime fixtures exercise the existing One DB/FTS/Timeline path; no actual native capture is performed.

Production prerequisites (not implemented/verified by this patch):

1. Build the fixed Swift capture helper as nested app code, exclude the synthetic fixture, and sign it in the managed app's designated helper location before signing the outer bundle. The native macOS host must resolve canonical app-owned helper/runtime paths, reject symlinks, verify the host's and helper's designated signing requirements and expected bundle identity with Security.framework (including the release signing identity, not a caller-supplied team identifier). Ad-hoc or missing signing identity is not sufficient proof. Do not pass an arbitrary resource path or inherited environment variable as authority. The staged Node runtime is the direct helper parent, so verify the actual signed app-owned launcher chain, not merely the helper executable's PID or path.
2. Add a dedicated native-only control channel between the verified managed host and its exact owned daemon. The existing generic authenticated renderer HTTP tunnel must not allow a capture-start route. Bind the app/daemon connection generation, workspace key and a fresh per-process explicit grant to the host channel; native host verifies current trusted main window and actual visible user action before issuing it, and can revoke synchronously. A separate challenge/domain for this control authority must never enter JavaScript or external MCP. The daemon's authority closure must stay valid throughout the private writer ticket, not just when the child starts. No restart or device permission state silently restores a prior grant.
3. The signed package must demonstrate actual TCC attribution for Screen Recording and Accessibility of the intended app/helper. With explicit user approval, first exercise only a purpose-provided synthetic foreground window; denied, inaccessible/unknown focused-control state, excluded app/title, app switch/generation change and sleep/session lock must cause no acquisition or persistence. Test revocation between prepare and grant, during capture/OCR, on quit and restart, and verify overlay content cannot be captured. Never launch a standalone helper against the person's desktop as a substitute for this package canary.
4. Reprise ac7fc332 (CaptureEngine.swift) captures a selected display with excluded-app filters, title preflight and post-acquisition context/generation checks, processes retained images and optionally reads browser addresses. This implementation intentionally uses a desktop-independent **foreground window**, strictly gated OCR **text only**. Reprise-quality image retention, secure display-level exclusion and URL provenance need their own verified storage/privacy contracts (including no bytes committed before final policy generation check, retention/deletion and content protection). No image/native permission/product capture acceptance is claimed here.


### Native package identity diagnostic (no capture grant)

The managed desktop now has one read-only `native_capture_host_identity_status` command for a trusted packaged main window. It uses only the native resource directory, its own executable and the exact retained managed daemon PID/receipt generation; the renderer provides no paths, process identifier, certificate requirement, Team ID or token. Verification is single-flight and off the main UI thread; recheck the same retained child's live generation before and after a verification. It returns a fixed state (including `identity-verified-not-armed`), never an executable path, certificate or capability.

The preflight deliberately rejects missing or ambiguous compile-time signing pins. Production uses `SOLUM_CAPTURE_SIGNING_TEAM_ID` (ten uppercase/digit Developer ID team characters), and requires the owner's pinned Developer ID Application leaf (.1.13) and Developer ID CA issuer (.2.6). For explicit local development only, use the mutually exclusive `SOLUM_CAPTURE_LOCAL_DEVELOPMENT_TEAM_ID` pin and the pinned Apple Development leaf with *both* iOS (.1.2) and macOS (.1.12) extensions, WWDR issuer (.2.1), and no Developer ID leaf extension. These are the code-signing OIDs under `1.2.840.113635.100.6`, documented in [Apple TN3127](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements) and [Apple WWDR CPS §4.11.23](https://images.apple.com/certificateauthority/pdf/Apple_WWDR_CPS_v3.0.pdf). The local result is separately named `local-development-identity-verified-not-armed`; it never satisfies a production requirement. Both pins set, invalid pins or ad-hoc signatures fail closed; neither profile falls back to the other or reads runtime environment. Both use fixed identifiers `dev.solum.app`, `dev.solum.app.capture-runtime`, `dev.solum.app.capture-helper`. It verifies the running host and owned Node process dynamically; the whole canonical app bundle and expected nested helper/runtime statically, with strict resource/architecture/nested-code validation and no signing-network access. File identities are checked again after verification. The expected helper is `Contents/Helpers/solum-native-capture`, not a renderer-chosen resource path. This **diagnostic is not a reusable grant**: it never instantiates a daemon capture authority or launches/asks permission. Re-check actual file/signature and same-stream control/parent identity at activation time; a result from a prior check is not sufficient against replacement races.

Ordinary local builds stage runtime, daemon and speech only. An explicitly pinned capture signing profile now enables **package construction, not capture activation**. It requires the owner's exact 40-hex certificate fingerprint via `--capture-identity`, a fresh build and the same pinned archive used for the runtime; N-API headers are extracted from that same immutable verified archive snapshot, removed from runtime resources and used for the addon build. Swift builds only the release helper (never the fixture) in private scratch. The helper, addon and verifier must be canonical thin Mach-O files for the selected architecture.

The builder signs only the owned private DMG copy, never the original Tauri build or installed app. It selects the exact certificate, signs Node/helper/addon/speech before the enclosing app using explicit hardened runtime and library validation, with only Node's `allow-jit` entitlement and, for the app itself, those of its `Entitlements.plist`. It verifies each nested role and the outer sealed package against exact profile requirements with Security.framework no-network validation, verifies flags/entitlements, then performs deep strict verification; all non-code resources retain their original manifest. Any failure prevents DMG publication. The signed result is in the DMG; the reported `appPath` is the unsigned/ad-hoc intermediate and must not be mistaken for that result. Local build signing disables timestamping and is **not** distribution/notarization. No real signed positive canary or actual private key has been used by this work. The production helper source factory and dedicated native one-shot gesture are now wired, but addon loading remains disabled; a static build signature is not runtime load authority. Native must verify the sealed package and actual Node kernel runtime/library-validation before the addon executes. Actual explicit signed local QA, Node JIT compatibility, TCC attribution and real owner consent remain prerequisites.

### Helper-side containment and future v2 transport

The `--owned-capture-v1` production entry has been removed; the separately built
synthetic fixture retains the v1 codec for existing daemon regression tests.
`--owned-capture-v2` now runs a bounded diagnostic handshake only if a pinned,
signed direct parent is verified. It reports unavailable and creates no capture
source or permission/metadata request.
This is intentional: the proposed native Rust host must directly launch and
retain the exact helper child on an anonymous AF_UNIX stream (fd 3), independently
verify child identity and issue the explicit, fresh native user grant after
mutual verification. The generic Node stdio parent cannot satisfy this stronger
contract. See [the helper contract](../native/macos-capture/README.md#production-helper-containment-and-future-authenticated-session)
for compile-time Developer ID versus separate Apple Development pins, exact
kernel peer identity, exact v2 diagnostic wire fields and nonreplay
session/acquisition receipts. Actual AF_UNIX synthetic socketpair tests exercise
admission, malformed/duplicate/wrong-binding/expired input, and one-use invented
acquisition receipts. No production capture transport activation, real signing/TCC,
screen capture or app permission has been proven. Do not stage/launch it as a
product capture feature until host and helper are integrated and qualified.

### Dormant native host v2 transport

The Rust host now has a private, non-renderer transport implementation for the helper's v2 hello/admit/admitted/status contract. It uses an anonymous AF_UNIX stream, fixed inherited fd 3, no listener/reconnect/ambient environment, null stdio, `POSIX_SPAWN_CLOEXEC_DEFAULT` and `POSIX_SPAWN_START_SUSPENDED`. The future package caller resolves only the exact nested signed helper; guest-signing identity and canonical package metadata are verified before resuming the direct owned child and again around admission/status. PID liveness is checked using the retained unreaped child, not an arbitrary PID or socketpair creator token. On failure/drop it disconnects and terminates/reaps only that exact owned child. Synthetic macOS child tests exercise suspension, unrelated descriptor exclusion and actual fd3 exchange using the test executable, not the real capture helper. Positive dynamic Security.framework verification of an actual signed suspended guest and real TCC attribution are still unverified.

The host's one-use private consent note binds SHA-256 domain-separated actual workspace identity, owned generation and canonical policy bytes, with revocation, 15-second total freshness, strict ASCII JSON control framing (128 KiB maximum, no escapes/unknown/duplicate fields), same retained identity/bridge callback and independently reconstructed NUL-separated session receipt. Read waiting checks revocation at bounded 50 ms intervals. The current only accepted result is `status.available:false`; no prepare/acquisition/grant/sample method exists in this host slice. It intentionally has **no production consent constructor, no launch caller and no renderer/Tauri command**. The future native direct user-action issuer, signed helper packaging, actual authenticated daemon-owned writer bridge and per-acquisition revalidation must all be implemented and independently verified before capture activation. Nothing in this transport can authorise actual screen capture by itself.


### Authenticated private daemon writer bridge (dormant composition)

The separate native host/daemon protocol now has a real writer endpoint implementation behind a private inherited Duplex, and a typed Rust caller. It is **not** an HTTP/MCP route, generic managed proxy, ambient environment key or device permission. The existing managed startup frame defines a separate raw key `SHA256("solum-capture-writer-key-v1\0" + exact 64-byte private launch challenge)`; neither public readiness digest nor managed HTTP token works. Native launch key is non-cloneable and volatile-wiped on drop; daemon bridge takes ownership of a key buffer and wipes on close/error. The optional capture-profile launcher now passes an inherited writer fd and the server attaches the bridge as described below. An exact single owned generation and private stream are required; the descriptor hint is not authority. Ordinary cold start remains unchanged.

The frame is one LF-terminated compact canonical JSON envelope (`body` canonical Base64 of compact UTF-8 JSON, `mac` lowercase HMAC-SHA256), bounded at 7 MiB decoded plus encoding overhead. HMAC domain is `solum-capture-writer-frame-v1\0 + direction + NUL + salt + NUL + exact body bytes`; initial salt is `initial`, then concatenated fresh host and daemon 64-hex nonces. No token crosses the wire. The host validates exact daemon response framing and independently reconstructs the offered workspace/generation/policy hashes from the expected workspace key, launch digest and actual canonical policy string. The policy includes writer trigger generation, enabled state, interval, excluded apps/notifications/keywords, strict secure field and scrub policy. Triggers also cover capture interval and workspace generation, so change/revert or restore invalidates a receipt. No logging of rejected material.

The Rust caller's ownership types consume `Offered → Admitted → Pending → Granted → commit` with no retry/replay. For admission the verified native helper session receipt must be reconstructed on both sides from the exact v2 helper/host nonces and workspace/generation/policy binding. Native direct consent and a live same-generation owner closure remain separate prerequisites; no setting or wire boolean can grant actual production capture on its own. Prepare obtains a private `NativeCaptureWriter` ticket from actual parsed context; only a random opaque bridge receipt leaves the writer. Revalidate compares actual context, independently computed context digest (`SHA256("solum-capture-writer-context-v1\0" + compact JSON array [activeApp pair, title, window identity, display ID, visible app pairs, notification app pairs, titles, complete inventory, secure field state])`), exact helper acquisition ID/nonce, prior receipt and current policy; it issues a fresh one-use commit receipt. Final commit consumes the receipt before the existing writer's transactional policy/permission/source checks and writes only the existing OCR text record/FTS/Timeline path. No image, external model or raw rejected metadata is written. Failure, malformed/duplicate/pipelined request, wrong HMAC, stale sequence/context/receipt, revoke/EOF or 15-second total bound closes the stream and cancels the ticket. A lost final response never repeats a possibly committed write.

The synthetic tests use both an actual isolated Node child with anonymous inherited fd3 and a disposable One DB, and the Rust typed caller over an actual local anonymous socketpair with a synthetic peer; shared independent HMAC vector agrees. They do **not** prove a real signed app/helper launch, real helper receipt/source adapter, user consent/TCC, or production capture. Those remaining composition steps and per-acquisition revocation/commit ordering require independent positive signed-package testing before activation. Current one-transaction bridge intentionally has no recurring scheduler/renewal or automatic re-arm. Remote revoke cannot roll back an already admitted committed transaction; native must stop before emitting commit, daemon revalidates immediately before transaction, and loss/uncertainty never retries.

### Optional managed launcher private writer fd

The native managed launch now retains an actual separate anonymous AF_UNIX endpoint for explicit valid compile-time capture signing profiles; ordinary unpinned builds still perform exactly the old stdin EOF challenge and stdout readiness receipt, and remove any ambient writer descriptor hint. The optional launcher consumes its Command (not reusable), reserves a vacant descriptor 64–4096 with `F_DUPFD_CLOEXEC`, and clears CLOEXEC on only that reserved child descriptor in an async-signal-safe pre-exec callback. No dup2 over stdio or Rust's spawn error pipe. The parent duplicate closes when the consumed Command drops. The still-owned child retains an explicit revocation handle, shuts down the exact stream before its termination/reaping, and allows one extraction of a non-cloneable stream/key/launch digest only after authenticated readiness; no renderer command uses it. Standard managed HTTP proof/connection is independent.

Node adopts only the optional inherited socket descriptor after the exact private stdin challenge has passed. It removes the hint from its environment, rejects non-sockets/TCP addresses, derives the separate writer key from that original challenge, and keeps the stream native-only. The server attaches it once after creating the owned workspace (never recovery-only), checks exact owner/context and persisted onboarding completion, and closes it before DB shutdown or startup error. A dormant channel does no writer/schema work and starts no bounded review timer until first frame (45 seconds for authenticated review, then one 15-second active lease after independent admission). The production composition independently denies admission even if an authenticated caller presents a wire consent claim, because possession of the launch key alone does not prove a signed native host/helper or actual user gesture. Only synthetic test composition supplies an explicit positive authority closure. A dedicated native one-shot gesture and verified signed helper source are wired, but the independent verified addon loader and actual signed UI/permission canary remain prerequisites.

The explicit cross-language native synthetic test launches Node through the **actual Rust managed startup**, both ordinary mode and optional writer mode, using the real daemon `readManagedLaunch` parser and synthetic isolated DB. It proves exact readiness, independent HMAC offer, matching workspace/launch/policy binding, removal of the descriptor hint, no descriptor delegation to an actual test-only Node descendant, and rejection of production admission; no real Solum app, signed key, OS permission or screen source is used. The ordinary native fake-child launch suite separately checks no ambient writer hint, no writer channel, bounded shutdown; optional child test proves exact one extraction and revocation of even a moved channel. This is actual private transport composition, **not** capture activation.

### Native host extraction and live helper receipt composition

The native managed host now shares a single exact owned-generation check between the existing read-only identity diagnostic and the future writer extraction boundary: retained live child PID **and** the same native managed token Arc, not a public digest, numeric PID, code-signing label or settings value. The package proof retains the exact daemon PID and revalidates static app/helper/Node and dynamic signed Node identity off the slot lock; the extraction gate then rechecks the owned generation, cancellation and a fresh private native gesture intent under the slot lock before the direct child's one-time channel extraction. The gesture intent means only an explicit request to begin a native confirmation flow, not permission to capture. It has no production constructor, cannot be deserialized or obtained from renderer/REST/MCP, and the existing tray capture preference toggle is **not** that intent. Invalid/revoked/expired intent, failed signature, wrong generation or a close during verification does not extract the stream; an extracted stream still revokes with its exact child. Tests use only a synthetic private intent and fake signature verifier; no production gesture UI or real positive signing was invoked.

The native helper and writer now use the same canonical workspace/generation/policy binding type. A helper receipt has no public constructor, clone or serializer; it is created solely after matching actual retained helper's same-stream v2 admission. The writer no longer accepts raw caller-supplied session/nonces. It takes the live retained helper session, claims its opaque receipt once, independently reconstructs the digest and exact binding, checks full helper identity/consent before and after private writer admission, and checks lightweight revocation/child liveness during bounded socket I/O. A failed liveness check invalidates the receipt, and a consumed claim cannot be retried even after mismatch or lost reply. Actual synthetic fd3 helper tests issue the typed receipt and feed it into the writer's local socketpair protocol; mismatched offers send no request and revoke-during-writer-admission terminates the exchange. Ordinary/optional managed Rust→Node fixture continues to prove real authenticated offer and explicit production admission denial. These are composition tests, not proof that the synthetic helper recorded anything.

The remaining security boundary is concrete: the native UI must issue direct user intent then present explicit native confirmation over the **actual authenticated writer offer** (not merely a saved setting), bind that accepted consent to the same signed host/helper/daemon and current policy generation, implement a verified real helper source adapter and per-acquisition/current writer receipt closure, and provide a signed-host trust proof to the daemon that cannot be fabricated by a manually launched process possessing its own launch challenge. The current helper only reports unavailable, and the production daemon independently refuses admission. No production caller extracts the channel or starts a helper; do not activate from a successful identity diagnostic, actual signed label, or synthetic consent test. Actual owned signed-package/TCC/device/secure-field canary and revocation ordering remain required.

### Independent daemon-side native attestation

The private writer admission now carries the retained helper's actual kernel process generation (PID, start seconds and microseconds), not only the same-stream session receipt. Rust obtains this with `proc_pidinfo(PROC_PIDTBSDINFO)` from the exact owned child, verifies actual direct parent and generation before/after helper admission and during live receipt polling. The daemon requires a separate native authority object to bind that exact helper generation and recheck it at every writer boundary; a valid private HMAC plus explicit-consent wire flag remains insufficient. Synthetic tests prove wrong/missing native helper binding or independent native authority revocation prevents a write even while the owned stream is live.

A macOS N-API verifier source and tests now implement the independent OS trust boundary: actual anonymous inherited peer audit token/direct parent; fixed compile-time Apple certificate profile/Team; exact dynamic host and Node role; canonical sealed app and exact signed nested addon; hardened runtime and explicit library validation without debug/dyld/unsigned-code exceptions. Its non-forgeable native handle verifies an exact signed helper direct child and kernel start generation, one bind only, then revalidates peer and helper; failed proof stays invalid. The signed addon identity is in the host package preflight and blocked signing plan. The daemon's typed authority adapter retains the native handle privately and checks exact helper bind/current; it is not a wire/API/renderer capability.

Production still **does not load** the module or enable admission: the final signing pipeline must prove the exact nested authenticated addon and hardened runtime *before* loading native code (do not execute a replaced addon in order to ask it to attest itself), and verify actual signed host/Node/helper plus explicit native gesture/offer confirmation, device/TCC and source adapter. Fictitious-pin and unpinned native module tests compile and reject; the actual Rust→Node synthetic inherited-FD fixture rejects the fake signer and forged native handle while the genuine private HMAC offer remains available. The native user confirmation must not be presented as an available recording start until these prerequisites are real. Existing saved/tray capture preference is not native consent; no current UI or renderer invokes an actual recording authorization.

### Native direct user review UI (compiled, not invoked yet)

A real AppKit `NSAlert` presenter and typed Rust confirmation path now exist for the text-only capture product. The native gesture intent returned from a successful exact owned-child channel extraction retains that launch's digest binding, not just the PID. Confirmation accepts only the authenticated writer offer from that same digest, checks the exact canonical policy hash, validates enabled/interval/exclusions/strict secure-field policy, and displays a localized EN/KO/JA native summary (screen pixels processed locally in memory; only OCR text saved; no images/video/audio stored or sent; actual interval/exclusion counts; secret scrub status; separate OS permission may be required). The dialog runs only on native main thread with active app and no concurrent modal, does not activate another app or request TCC, and requires explicit second-button selection; Cancel/Escape is safe, Return cannot silently consent. Gesture/current owned generation is rechecked after the decision, and the one-use consent note inherits its revocation handle.

The actual dialog is compiled but intentionally has **no production direct gesture issuer or caller** while the signed addon/source/authority path is unavailable. Do not present a Start UI or promise recording before that security boundary is connected. Synthetic confirmation callback tests exercise exact-offer mismatch, invalid secure policy, decline, and revoke-during-review without displaying any dialog. Positive signed native source, true user gesture and review presentation, actual permissions, and a usable bounded human review lease (currently the strict private offer/gesture lifetime is 15 seconds, so an expired confirmation must safely fail, never silently renew) remain explicit product canaries.

### One-shot host typed source-to-writer composition

The Rust host now composes the actual typed v2 helper protocol and private writer transaction in one consumed operation. It first requires the retained helper's authenticated `status.available:true` (production helper currently returns false, so the production path cannot reach writer arm). The writer admission independently binds the exact live helper receipt and generation. A typed prepare carries the exact authenticated canonical policy bytes (canonical Base64); the helper returns actual bounded context bytes and digest. Rust independently decodes strict typed JSON (duplicate/unknown fields, noncanonical Base64/JSON, malformed/blank/incomplete source or secure field fail), recomputes the domain-separated context digest, then obtains the daemon's private writer ticket. It then requests a fresh acquisition challenge with the prepared ID/context; the helper's independently re-read context is decoded, hashed and compared field-for-field. The daemon revalidates the writer ticket and exact challenge. Only an opaque, privately constructed writer pixel-grant proof matching the same binding, helper session, acquisition ID/nonce and context authorizes the single helper grant. A claimed digest, wire boolean, valid helper label or saved preference cannot substitute.

The helper's terminal sample is bounded at 7 MiB decoded envelope / 1 MiB text and exact source/timestamp shape; context is independently decoded and rehashed back to the same preparation and acquisition context. Only then does the writer consume the grant and revalidate current policy, source, secure input and permission inside its final SQLite transaction. No image bytes, actual app data or raw rejected content are stored by this host slice. Exact IDs/session/nonces, monotonic absolute deadline and state are single-use: no second acquisition, retry, or replay after any ambiguous result. The host checks retained helper generation/consent and native daemon generation during every bounded exchange; while waiting on the helper it also checks that the writer stream remains open and has no unsolicited data. Failure closes both owned streams, so a lost commit response is never retried. The active writer cheaply polls owner/current policy generation every 50 ms while waiting on a helper; a policy change/revert or owner loss closes the stream even without another request, and independent signed authority is still checked at each writer boundary. This is cooperative revocation, not a claim that remote policy change can roll back already acquired pixels or an admitted committed transaction.

A **DEBUG-only, SPI test fixture** uses the separate never-staged Swift `NativeCaptureFixture` executable, fixed synthetic Unicode context and invented text over the real fd3 typed protocol; no ScreenCaptureKit, Vision, AX, TCC, model or screen is accessed. Actual Rust host→actual Swift fixture→actual Node private writer→disposable OneDB/FTS/Timeline was tested in two cases: successful exact one-shot stores exactly one searchable Timeline record; context changed immediately before acquisition produces no grant/sample and zero records. Native malformed/cross-bound/late/revoked payload tests and daemon policy ABA/independent authority tests cover additional denial paths. Existing Swift unit tests separately use generated-image OCR, not actual capture. The real signed helper/source factory and trusted native gesture/consent now compose the one-shot path; the signed hardened daemon addon remains **deliberately un-loaded**, so production cannot admit capture until a positive signed device/TCC/security canary. The synthetic fixture and its debug SPI are never a production launch alternative.

### Independent pre-load trust checkpoint (not an activation)

The private host-side verification now checks the actual live signed host and
retained daemon/helper code object against its exact canonical package location,
not just the certificate role/PID. It checks the static CodeDirectory for the
explicit hardened-runtime and library-validation flags; the helper and
addon allow no entitlements, the host exactly those of `Entitlements.plist`,
and Node allows exactly `allow-jit` only. This
matches the explicit signed package builder. Static entitlements must be
requested using Security.framework's requirement-information flag; certificate
information alone is not sufficient. Runtime code status is checked for valid
and not debugged before and after examining the dynamic code's static identity.
The native host, staged verifier and daemon-side N-API attestation share the
same policy rather than accepting divergent exception lists. This uses public
Security.framework signing and dynamic status APIs, without claiming those
public status flags themselves attest an independent live library-validation
bit. The actual signed Node load canary remains a release gate.

The current product remains denied at independent writer readiness: no addon
loading or automatic permission request. The dedicated native menu gesture and
verified helper source factory are now wired, but cannot receive a writer grant. The distinct one-shot typed bridge has a
synthetic end-to-end canary; it does not establish a recurring capture
scheduler or real TCC attribution. The real signed app requires a chosen,
authorized Apple Development or Developer ID certificate under the existing
pinned profiles, a successful exact nested package/load canary, and owner
approval for screen and Accessibility permissions. Ad-hoc signatures,
ambient environment, wire booleans or an inherited FD alone cannot replace
that identity. A code change or reinstall does not itself grant permission.

Reprise's native `CaptureEngine` (user-owned source reference
`ac7fc332b4d579930fe757f8b393285ab9345fb6`) is a same-process Swift capture
owner: it uses a display-wide ScreenCaptureKit filter with excluded
applications, whereas Solum's existing `MacWindowCaptureSource` uses
`desktopIndependentWindow` and exact before/after source inventory. A direct
display-wide transplant would need to separately establish the same complete
inventory and notification/secure-field boundaries. The existing
`makeMacCaptureV2Owner` already composes the real foreground window source,
secure-field probe and native OCR. The missing work is trusted activation
and the lifetime of a real capture grant, not another screenshot engine.

A same-process Swift library linked into Tauri's native host could remove the
separate screen helper and its process-generation attestation. Such a design
would require a new audited typed FFI boundary (opaque owner, cancellation,
exact context/grant, bounded sample, no renderer access), the host's own
ScreenCaptureKit and Accessibility permission attribution, and an independently
authenticated daemon writer authority for the actual signed native host (not
a generic HTTP route or a caller-supplied flag). It would retain OneDB's
transactional owner; moving direct writes into Tauri would undermine that
single-owner boundary. It would not remove the need for genuine signed package
identity or actual TCC testing, and it would require re-verifying the existing
cross-language end-to-end canary on the new path. Retaining the existing
separate helper is the shorter defensible path with the current verified
source, transport and storage composition. Actual full image retention and
recurring capture are separate consent/storage/lifetime milestones from the
present text-only foreground-window bridge.


### Native one-shot entry (independent signed-loader gate remains closed)

For a genuinely signed profile only, the separate native tray event "Capture
screen text once…" can issue a one-use direct native intent. This is distinct
from the persisted Pause/Resume preference and not a renderer/Tauri command.
It retains the current owned daemon generation and exact workspace, verifies
the signed nested package off the main thread, extracts just its private
writer channel, and authenticates the exact policy offer. The offer's
`authorityReady` is derived from presence of an independently constructed
daemon native attestation, never a caller field or grant. In today's daemon it
is false: the one-shot path returns `signed-verifier-unavailable` before a
native dialog/helper, and stores nothing.

Once that independently verified loader exists, the same path will require
existing screen-recording and Accessibility grants on the native host before
a main-thread AppKit confirmation, and recheck the exact retained generation
and offer after the explicit click. The real signed direct helper is launched
suspended and verified before resume. Only after its authenticated explicit
session is admitted does it create the actual foreground-window source and
secure probe. The helper checks its own existing TCC permissions without
requesting either. Only after daemon-independent helper admission and exact
policy snapshot can it wait up to four seconds for the user to switch from
the confirmation window to the intended foreground app. Unknown or secure
state rejects the selected source; this is not a search across excluded
windows. The existing typed fresh context, daemon ticket, native challenge,
writer-issued one-use pixel grant, before/after source checks and final
transaction remain unchanged.

The review deadline is 45 seconds, separate from the original 15-second
active acquisition lease; no additional pixel time is granted by waiting on
the dialog. A deny, timeout, cancellation, policy/identity drift or lost
response never retries or restarts the managed child. The one-use stream is
consumed, so another attempt requires a fresh authorized launch; persistent
scheduling and safe renewal remain separate work. The main window receives
only a coarse local `solum:native-capture-result` event, not any private
content. This is a concrete signed-path composition, not a live capability
claim. Actual before-load trust for the signed Node/addon, positive signed
package identity, helper and host TCC attribution, and one explicit real
capture must be separately verified with the owner's permission. No ad-hoc
or unsigned path satisfies those gates.
