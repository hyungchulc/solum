# Meeting automation (#13, #14, #15)

This document records what exists and the boundaries for the future native loop.
The isolated `AutoMeetingPolicy` in `packages/core/src/meetings/autoMeeting.ts`
is an inert decision helper, **not** an installed or enabled auto-recorder.
There is no new UI setting or OS permission request in this slice.

## Current feature status

| Stage | Current implementation | Missing native/product wiring |
|---|---|---|
| Start/end | #125 manual start/pause/end from Home/Meetings and the in-app shortcut. WebView microphone + AudioWorklet, an owned recording lease and bounded PCM upload to One DB WAV. | Verified joined/end source, device-local opt-in, macOS microphone/system-audio acquisition/permission ownership, actual global notification and recording state. |
| Transcript | #125 preserves manually supplied text, timestamps and speaker labels; #289 native Swift file speech foundation. #301 open one-shot explicit file process bridge. | Pass only the finalized owned audio file to the authorized on-device recognizer; write transcript to the same unchanged completed record; durable pending/failed state and retry/cancel. |
| Summary | #126 manual review-and-save with existing structured decisions/todos/points; `summarizeMeeting` uses the chosen model or `pickedNotes` with no model. | Opt-in automatic local summary after a successful complete transcript; durable source-bound idempotent publication, notification after commit, explicit external-provider consent and a separately approved Memory Hub write/proposal. |
| Mid-meeting assistance | #128/#129 in-app captions and latest-turn answer/auto-answer after silence with user-selected privacy/model and existing approval flow. Browser speech fails closed if local recognition cannot be proven. An opt-in [window above other apps](native-captions.md) shows the captions and the answer, with device-local global shortcuts. | Native local live recognizer and optional system audio, exclusion/source checks immediately before acquisition and every provider dispatch. |

Reprise's [MeetingDetector at ac7fc33](https://github.com/hyungchulc/reprise/blob/ac7fc332b4d579930fe757f8b393285ab9345fb6/Sources/Reprise/MeetingDetector.swift)
uses exposed window/bundle/URL metadata, filters pre-join/lobby/idle titles, and
polls visible windows with a locked-session check. Its
[MeetingPrompt](https://github.com/hyungchulc/reprise/blob/ac7fc332b4d579930fe757f8b393285ab9345fb6/Sources/Reprise/MemoryExplorerView.swift)
presents Record/Dismiss. That is a useful *hint* and prompt flow, not proof that a
meeting has joined or ended. Reprise's native recorder seals audio before
transcription and can automatically summarize after transcription, with its own
preferences. Solum must not assume those preferences authorize capturing or
sending data from this app.

## Native adapter contract

A real adapter must acquire trustworthy app-specific **joined and ended**
evidence (e.g. an authorized integration that reports a joined-call lifecycle,
not just a browser meeting URL). The source identity is an opaque joined-call
identifier and verified app/bundle identifier; use a fresh identity for a new
call, including if the meeting link is reused. Generic window names, visible
application titles, calendars, URL pattern matching and microphone-use hints
alone do not meet this boundary. There is no verified universal macOS joined-call
signal wired in this repository. Source-specific support must be demonstrated
against synthetic/test calls before it can offer automatic operation. Unsupported
apps may show an explicit Record/Dismiss hint instead.

The native coordinator must, without introducing a permission prompt or recording
on its own:

1. Establish a device-local opt-in plus existing OS microphone authorization,
   and existing system-audio authorization if that source is requested. Know
   the interactive session is active and unlocked; unknown or blocked is not
   permission. Verify current exclusions and source identity, never use the
   app that happens to be frontmost as the meeting's source.
2. Observe a fresh monotonic snapshot from that adapter. A verified joined
   source must remain stable for at least two seconds; gaps above fifteen
   seconds reset the debounce and invalidate an active/pending acquisition.
   Hints alone never start. Source switch, permission/exclusion change, loss
   of known evidence, lock, shutdown or verified end stop/cancel the owned
   acquisition; wire lock/sleep/termination events immediately, not merely
   on the next poll.
3. Issue exactly one native start under the existing workspace key, fresh
   coordinator epoch and owned recording lease; show an obvious recording
   state and Stop action. Recheck permissions, exclusions, session, and
   workspace immediately before opening the source and before publishing
   samples. Do not adopt or stop a manual/other recorder. A matching start
   acknowledgement can race cancellation: if it succeeded late, stop only
   that lease. A rejected acknowledgement must be cleaned up by its own
   native caller, not adopted by another coordinator.
4. Stop using the exact request identity and owned lease. On uncertainty,
   retain stop-in-progress and prevent the next acquisition until terminal
   acknowledgement; retry only that owned stop. Manual stop/dismiss or failed
   start suppresses auto restart of the same joined session until verified
   end. Keep this device-local and in memory; after app restart use fresh
   opt-in/session checks and reconcile owned leases before enabling auto
   capture. Never automatically resume an abandoned recording.
5. Keep recording metadata private. The policy returns commands and no
   media, transcript, URL, notification, or model request. Its tests use only
   invented identifiers and permissions.

## Completion pipeline

There is no automatic-summary consent preference or automatic transcript-ready
callback on current main. Do not run existing manual summary APIs automatically.
After the native recorder and file transcription bridge are wired, the
completion owner should:

- finalize the owned recording once, retaining complete sealed audio before
  starting transcription; if no audio or transcript exists, report the
  waiting/failed state, not a successful summary;
- use explicit on-device transcription only after the user enables it; no
  external fallback without an independently chosen destination and informed
  consent for the transcript/audio;
- bind a durable completion receipt to workspace generation, recording ID and
  completed transcript revision. Compute the default summary without network
  or provider calls using existing `pickedNotes`; never overwrite a manually
  saved summary or a changed transcript. Commit the summary and its receipt
  atomically, then publish at most one completion notification. The receipt
  must survive restart and suppress duplicate notifications;
- let the user disable automatic processing and cancel outstanding local
  work; before committing, recheck consent, workspace, source and revision.
  Publish no success notification when stopped, failed or uncertain.
  A Memory Hub proposal/write must follow its own existing provenance and
  approval boundary rather than silently exporting text to a new system.

Actual macOS acceptance remains open: fixture meeting app, user-authorized
microphone/system audio, start/end, visible stop, permission and excluded-app
revocation, restart/lock, finished audio/transcript/summary, one notification,
and real native caption assistance without cloud calls. The pure policy tests
prove none of those OS operations.
