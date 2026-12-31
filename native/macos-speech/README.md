# Native on-device file speech recognition (macOS)

Part of #13 and the native speech prerequisite for #14. This independent,
dependency-free SwiftPM library is **not** yet linked to Tauri, the daemon,
recordings or live captions. It is not a recorder or meeting detector.

The host creates a `LocalSpeechSession()` on the main actor and explicitly
calls `transcribe(fileURL:localeIdentifier:timeout:)` only for a local audio
file that the user has chosen to transcribe. The production backend is Apple
Speech; the injected backend is internal to the library for deterministic
tests, not a provider selector.

- The host can inspect the existing `authorization` state without requesting
  it. Only already-authorized requests proceed. The library never calls
  `requestAuthorization`, prompts for permissions, or starts a microphone.
- The requested locale must have an available recognizer with
  `supportsOnDeviceRecognition == true`. The recognizer's actual locale must
  match the requested locale (hyphen/underscore and case normalized), not an
  implicit language fallback. The native file request unconditionally sets
  `requiresOnDeviceRecognition = true`. There is no network, cloud recognition
  or alternate provider fallback. If local support is missing, return a fixed
  failure code instead of trying an alternative.
- Only absolute, canonical, regular, non-symlink file URLs on a filesystem
  that reports itself local, between 1 byte and 256 MiB, are accepted. A
  remote URL, remote volume, directory, symlink, missing/empty/oversize file
  or unknown local-volume fact is refused. The caller must own the file and
  maintain its canonical path and immutable identity throughout recognition;
  a URL-based Speech request is not a descriptor-based security boundary.
  The module does not scan, copy, save or delete recordings.
- One recognition is active per session. Partial events are ignored, and the
  outcome is a single final nonempty transcript (at most 256 KiB UTF-8),
  failure, cancellation or timeout. No error text, private paths or partial
  transcript are logged. The host owns any later storage and must recheck
  its recording and consent state.
- Cancellation (Swift task cancellation or explicit `cancelActive()`) and the
  positive, at-most-120-second callback timeout cancel the platform task best effort.
  A thread-safe per-operation state orders the cancellation request against
  terminal acceptance, even before the main actor can run cancellation cleanup.
  Cancellation requested first suppresses the final transcript; cancellation
  after terminal acceptance does not change that outcome.
  Generation/operation identity and clearing the continuation before
  cancellation prevent stale, synchronous, duplicate and late callbacks from
  producing another terminal result. A callback observed after the monotonic
  deadline cannot win against a delayed timer. A platform call is not a hard real-time
  guarantee; cancellation cannot promise that OS work stops immediately.

The actual packaged app will still need a separate permission design
(including purpose string and capability/entitlement requirements), explicit
user interaction, an owned-audio lifecycle, storage and UI integration,
timestamps/speaker handling, and a local recognition acceptance test on an
authorized clean device. #13 and #14 remain open.

## Testing

```sh
swift test --package-path native/macos-speech --jobs 1
```

The unit tests exercise the production session's policy and lifecycle on
macOS with fake recognizers and disposable local placeholder files, not real
audio. The Apple Speech adapter is compiled against the native SDK.
Actual Speech recognition is intentionally **not verified** if the test
process has no existing authorization; do not request it for automated QA.
No microphone, actual recordings, remote models or user data are used.

## Explicit native file helper (one request, one result)

The SwiftPM executable `solum-local-speech-file` provides a versioned local
process boundary for a future trusted native host. It is intentionally not
wired to recording completion, the daemon, Tauri, or app permissions yet.
The caller must first establish explicit user consent and ownership of an
immutable canonical local audio file, and keep those true for the entire
operation. No invocation starts a microphone or requests authorization.

Pass **no arguments**. Write one UTF-8 JSON tuple (at most 8 KiB including
whitespace) to the child's stdin, then close stdin:

```json
[1,"transcribeOnDevice","/absolute/canonical/owned.wav","en-US",30000]
```

Fields are protocol version `1`, the literal local-only operation, the
absolute canonical file path (not a URL), an exact locale identifier, and an
integer timeout in milliseconds (1–120000). No extra fields, alternate
operation, implicit language/provider fallback, relative path or traversal
components. This contract is not a grant of authority over an arbitrary
path; the trusted caller, not the helper, enforces file ownership. The
existing session rechecks authorization, file validity and on-device support.

Stdout is one UTF-8 JSON object terminated by LF (at most 2 MiB, including
JSON escaping and LF). Possible forms:

```json
{"version":1,"status":"transcribed","text":"Synthetic example"}
{"version":1,"status":"failed","code":"authorizationNotDetermined"}
{"version":1,"status":"cancelled"}
{"version":1,"status":"timedOut"}
```

Only `transcribed` contains speech text; invalid requests, errors, deadlines
and cancellation do not echo the request path, OS error or partial text.
Failure codes include `invalidRequest`, `authorizationDenied`,
`authorizationRestricted`, `authorizationNotDetermined`,
`authorizationUnknown`, `invalidLocale`, `invalidFile`, `invalidTimeout`,
`unavailable`, `onDeviceUnsupported`, `busy`, `recognitionFailed`,
`emptyTranscript`, `transcriptTooLarge` and defensive `responseTooLarge`.
A normal process exit means the terminal envelope was written, **not** that
recognition succeeded. The caller must keep stdout private, bound process
runtime (including stdin EOF and framework startup), validate the one result,
and treat missing/malformed/extra output or nonzero exit as failure. There is
no cancellation command over the closed stdin; a future host must cancel by
terminating its own child and discard any stale result. No result is saved by
the helper. Native packaged permission/local-recognition and recording/file
lifecycle integration remain open under #13.

Tests use the injected session backend with disposable non-audio placeholders
and the actual executable only for malformed, bounded requests that cannot
reach native recognition. Do not request permissions in automated QA.

## Local bundle staging and remaining recording integration

The local macOS app/DMG builder includes the helper at
`Contents/Resources/speech/bin/solum-local-speech-file` after a private
architecture-specific SwiftPM release build. It verifies the staged bytes
and executable mode through the bundle and DMG staging copy. It never launches
the helper or asks for authorization. This is packaging preparation, not a
signed installed Speech permission grant or a recording integration.

`solumd` starts the helper for two things (`nativeSpeechOwner.ts`): a finished
recording, and since #184 a message that the user has spoken into the message
field, once the button was let go of. That press is the consent, and the sound is
complete and sealed in a private file of its own before the helper gets it. The
route for it takes the sound itself, never a path. To know whether a language
works before anybody speaks, `solumd` also names a file that does not exist: the
session checks authorization and language first, so `invalidFile` says that both
are fine. Keep that order.

For a recording, the host must only schedule a helper after successful owned
recording finalization and an explicitly permitted local transcription policy.
The recording completion claim, exact workspace and recording lease, sealed
canonical file identity/digest, helper deadline and single terminal response
must remain current until durable transaction commit, and must be cancelled
on stop, workspace/consent change or shutdown. Verify actual signed helper
TCC attribution (including purpose strings and applicable capabilities) and
on-device authorization separately; never an automatic grant, implicit cloud
fallback, or generic endpoint that accepts a path or transcript. A subprocess
exit alone does not prove a transcription succeeded.

The current result is plain final transcript text, not speaker labels,
timestamped segments, multi-language long-recording chunking, or Reprise's
macOS 26 SpeechAnalyzer path. Those and actual native acquisition remain
separate #13/#14 gates; no claim of complete meeting parity.

## Frames of a movie

The same executable also reads single frames, so that the app has one program to
build, sign and check instead of two. It does so only with exactly one argument,
`movie-frames`, and shares nothing else with speech (`Sources/SolumMovieFrames`).
Reprise keeps its old screens in movies with one frame per second, and `solumd`
(`movieFrames.ts`) asks for the ones that an import had to leave there (#131).

The request on stdin is one JSON tuple of at most 64 KiB, with at most 500 offsets
in seconds:

```json
[1,"movieFrames","/absolute/owned.mp4",[0,1,2]]
```

The answer has one part for each offset, in their order: the length as four bytes,
the lowest first, and a JPEG of that length. A frame that is not there, or not
within half a second of its offset, has the length 0. What is no request gets no
answer and exit code 1. The caller owns the movie, a private copy without
encryption, and removes it once the program has ended.

## Apple's model

The same executable also asks the on-device model of Apple Intelligence, so that
the app has one program to build, sign and check instead of two. It does so only
with exactly one argument, `apple-model`, and shares nothing else with speech
(`Sources/SolumAppleModel`). `solumd` starts it for each request
(`packages/core/src/models/appleModel.ts`, #515) and stops an answer by ending it.

The request on stdin is one JSON tuple of at most 1 MiB:

```json
[1,"state"]
[1,"answer","instructions","prompt"]
```

The answer is JSON, a line at a time. To `state` it is one line with one of `ready`,
`notBuilt`, `oldSystem`, `notEligible`, `switchedOff`, `notReady`, `language` and
`unknown`, and with `window` in tokens where macOS says it. No model is asked then.
To `answer`, `{"window":4096,"input":812}` comes first where macOS can count, then
`{"more":"…"}` for what is new of the text or `{"text":"…"}` for all of it from its
start, and last `{"done":true,"output":64}` or `{"failed":"…"}` with a state or one of
`tooLong`, `declined`, `busy`, `languageOfText` and `failed`. A request that leaves
less than an eighth of the window for the answer is `tooLong` before the model gets
it. What is no request gets no answer and exit code 1.

The code needs the SDK of macOS 26 (`#if canImport(FoundationModels)`), and the
numbers the one of macOS 26.4. The package still starts on macOS 14. The tests use a
stand-in and only ask the real system whether it could answer.
