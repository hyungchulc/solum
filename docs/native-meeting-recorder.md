# Native meeting recorder boundary (#13)

This trusted internal bridge is stacked on #354. It is executable with a fake
native driver and real disposable One DB WAV storage, but it does not itself
detect a real joined meeting, request permissions, open any device, provide a
native UI, transcribe audio or send a model request. No HTTP, WebView, MCP or
agent entry point is provided. Only an installed trusted native coordinator
may supply the driver.

Reprise at ac7fc332 ([MeetingRecorder](https://github.com/hyungchulc/reprise/blob/ac7fc332b4d579930fe757f8b393285ab9345fb6/Sources/Reprise/MeetingRecorder.swift),
[SystemAudioRecorder](https://github.com/hyungchulc/reprise/blob/ac7fc332b4d579930fe757f8b393285ab9345fb6/Sources/Reprise/SystemAudioRecorder.swift),
[MeetingDetector](https://github.com/hyungchulc/reprise/blob/ac7fc332b4d579930fe757f8b393285ab9345fb6/Sources/Reprise/MeetingDetector.swift))
uses explicit Record/Dismiss hints, existing microphone authorization,
AVAudioRecorder and ScreenCaptureKit audio-only writer, late-start stop,
four-hour cap, sleep/session lock cancellation and seal-before-transcription.
The metadata candidate is not a verified joined/ended signal. System audio can
include unrelated apps in that design; Solum's automatic path should require
source-isolated call audio or explicitly authorized inclusion with actual
exclusion enforcement. Never silently downgrade requested sources or broaden
scope to the whole display when application scope cannot be proven.

Native implementation requirements:

1. A provider-specific trusted lifecycle adapter must report verified joined /
   ended with opaque per-call identity, and fresh, monotonic sensor snapshots;
   window titles, calendar, URL, foreground app and microphone use are only
   prompt hints. Unsupported source may offer an explicit Record/Dismiss
   prompt but not auto-start. No source is marked supported in this PR.
2. Host supplies explicit device opt-in, known microphone/system-audio OS
   permissions, session active/unlocked, exact workspace and current exclusions.
   A genuine visible native Stop indicator exists before starting. Verify OS
   permission immediately before opening each source; never request it in the
   automatic path, never drop the indicator while capture might continue.
3. Native bridge admits exact fresh lease into existing One DB single lane.
   Even an abandoned manual capture is never adopted or finalized. Source
   startup checks the guard again; driver must not return startup success
   unless all requested sources are active and owned. A native driver must
   isolate and normalize/mix PCM16 mono 16 kHz with bounded chunks, monotonic
   byte offsets, heartbeats while no samples and the existing four-hour bound;
   no screen frames. Do not deliver samples until startup has been acknowledged.
   Every write rechecks exact workspace, lease, current source and consent under
   SQLite write lock. Closing stale callback from a different owner does
   nothing. No native stream is actually opened here.
4. Lock, sleep, exclusion/permission revocation, workspace switch, capture
   failure and incomplete stream call interrupt immediately, independently of
   polling; explicit user Stop and verified meeting end are normal closure.
   Set no-more-samples before waiting for native termination. Stop resolves
   only on confirmed silence of this precise handle (including pending/late
   starts); uncertain stop blocks next start and can be retried for that
   handle. Host must implement timeout/stop on the real process, not treat
   cancellation of a promise as device silence.
5. Successful stop seals existing owned WAV. Only a successful, nonempty,
   complete recording exposes an internal completed receipt; partial recovery
   remains manually accessible without a claimed successful completion.
   The #360 completion lane's durable receipt must be enrolled *inside the
   same recording finalizer transaction*, only on normal complete native
   closure; do not trigger from the transient status or enroll interrupted
   capture. Integration must pass this exact normal/partial decision to the
   #360 finalizer. #301/#373 host still needs local transcription authorization,
   owned sealed immutable file, terminal envelope verification and summary
   receipt. This draft does not automatically invoke it.

Verification uses invented joined-source metadata, placeholder PCM and synthetic
failed/cancelled driver; never actual microphone, system audio, private records
or native permissions. Real signed macOS app capture (with test-call
authorization), mixing, source isolation, visible state, permission revocation,
sleep/wake, process exit and complete file/transcript QA remain open.

### Combined internal completion lane

The installation-owned `NativeMeetingCoordinator` joins the trusted native
recorder and `NativeSpeechCompletion`. A normal acknowledged, stop-confirmed
native lease with an exact nonempty sealed WAV enrolls a durable completion
receipt in the same finalizer transaction. A separate, independently
authorized native Speech owner must prepare an immutable copy, verify its
digest and current authorization, claim the exact enrolled record, return
the single #301 terminal result after actual child exit, and release only
its owned copy. The original audio is retained. A denied authorization,
missing/changed file, partial/interrupted recording, invalid terminal,
workspace switch, safe mode, or stale receipt does not produce a false
summary. A release failure leaves the native Speech owner blocked; the
coordinator does not silently start another process.

This is a trusted internal interface, not an installed host, public route,
WebView command, or provider. The automatic recording and local transcription
switches are still not advertised as functional before exact signed macOS
helper TCC attribution, actual source-specific joined/ended evidence,
visible Stop UI, native microphone/system audio isolation, on-device
recognition and child teardown are verified. No authorization is requested
by the coordinator. The current helper accepts at most 256 MiB and outputs
plain final text, not speaker labels or timestamps; a larger sealed
recording stays available for manual handling.

Synthetic verification uses a real disposable WAV with invented PCM and
fake authorized source/Speech owners only, not a real meeting, microphone,
screen, Speech framework operation or provider.

### Concrete native microphone source

The standalone [macOS MeetingMicrophone library](../native/macos-meeting/README.md)
provides a nonprompt AVAudioEngine input source, owned 16 kHz mono PCM
conversion and bounded acknowledged mailbox. It supports no system audio,
and does not infer any joined/end event or install a production host.
NativeMeetingDriver now separately activates after the exact accepted lease
startup acknowledgement, and requires an exact request+lease stop receipt
with a complete/partial result before finalization. A wrong/missing stop
receipt blocks new recording; a partial result cannot enroll #360. Native
hardware/permission, provider-specific actual joined/end evidence and
trusted native transport wiring remain explicit acceptance gates.
