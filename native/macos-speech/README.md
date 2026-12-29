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
