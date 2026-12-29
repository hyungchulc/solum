# macOS meeting microphone source (#13)

This is a dependency-free native **microphone-only** PCM source for the trusted
Solum meeting coordinator. It is not registered in the application, creates
no automatic meeting, requests no OS grants, accesses no recording file,
and has no WebView/HTTP/MCP entry point. It does not implement system audio.

The installed host must first establish actual verified joined/end source
evidence for automatic recording, **or** a single-use explicit user Record
gesture for manual recording. Both require current exact workspace and
recording lease, affirmative device consent, known interactive/unlocked
state, verified source exclusions, and a visible Stop indicator. No app name, browser URL/title, calendar event,
microphone activity, or frontmost-window heuristic proves joined/end.
Reprise's native MeetingDetector explicitly emits **hints** for a Record or
Dismiss prompt; its SystemAudioRecorder captures display-wide audio. Neither
is a verified automatic join or source-isolated system audio signal. An
unavailable source must remain off rather than infer recording permission.

Only after that admission may the trusted host call `start` with the matching
lease, a thread-safe nonblocking authoritative gate and interruption callback.
The concrete driver checks existing microphone authorization with
`AVCaptureDevice.authorizationStatus` and current console status without
prompting; it does not call requestAuthorization. It creates an owned
AVAudioEngine input tap and streaming AVAudioConverter for 16 kHz mono
signed little-endian PCM16. Native measurement and permissions on the exact
signed bundle are still required; a Swift compilation alone is not proof of
actual hardware success. The separate activation call must follow the
existing NativeMeetingRecorder policy startup acknowledgement within five seconds or the native source stops. Gate
revocation is checked even before activation. Pre-activation
samples never enter the mailbox.

A bounded 512 KiB / 128-chunk mailbox retains exact monotonically increasing
byte offsets, and only drops a chunk after the host acknowledges a matching
owned One DB write. Duplicate reads return the same first chunk, so a lost
response may be retried without duplication. Backpressure, mismatched ack,
format/conversion fault, revoked gate, sleep and session resignation stop
admission and report interruption. A system-audio request is refused, never
silently downgraded. The host must react to source changes immediately, and
must supply a functioning nonblocking gate, enqueue/ack transport and
heartbeat independent of sample production.

Exact lease stop confirms the engine no longer reports running, with an
explicit complete/partial receipt; no pending or unacknowledged PCM may be
called complete. The host binds this receipt to the exact request+lease
in the TypeScript NativeMeetingDriver and must not treat missing/stale or
uncertain stop as silence. A partial receipt retains only accepted audio,
never enrolling automatic transcription/summary. Persisted audio and
native acquisition still require actual signed app acceptance, including
OS lock/revocation, no unintended speaker loopback, process termination,
real device backpressure and session expiry.

## QA

`swift test --package-path native/macos-meeting --jobs 1` uses invented
in-memory AVAudioPCMBuffer values and mailbox chunks only; it never
instantiates the native microphone driver, checks or grants OS permissions,
opens a microphone, captures system audio, or reads any user files.

### Provider evidence and per-call consent

The current product has no verified join/end provider adapter. The Meetings
page and Privacy settings explicitly say automatic recording is unavailable;
no toggle, metadata scan, permission request or automatic device startup is
exposed. Reprise's window metadata detector can suggest a Record/Dismiss
prompt but cannot serve as a verified provider connection. A future supported
provider must bind local trusted session evidence to an opaque, non-reused
joined-session ID and actual app identity, provide authoritative end events and
fresh availability, and stop on disconnect. Do not use accessibility titles,
foreground app, calendar, browser URL, audio activity or disappearance as proof.

The trusted native host must use `NativeMeetingConsent` to offer the exact
verified session and requested microphone/system-audio scope, and accept only
its current offer after a direct user confirmation. The ephemeral grant is
bound to workspace, app, joined session and audio scope; revoke on source or
privacy loss, lock, permission loss, expiry, cancellation or restart. No
persisted consent, global device opt-in alone or context from a different call
can start this recorder. `NativeMeetingRecorder` now independently checks the
binding on every sample and permits a matching authoritative end only to seal
the previous recording. No provider feed or actual native confirmation UI is
installed by this change. Actual signed-app permission and provider acceptance
are separate requirements.
