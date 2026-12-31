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
| Mid-meeting assistance | #128/#129 in-app captions (also during a recording of Solum, see below) and latest-turn answer/auto-answer after silence with user-selected privacy/model and existing approval flow. Browser speech fails closed if local recognition cannot be proven. An opt-in [window above other apps](native-captions.md) shows the captions and the answer, with device-local global shortcuts. | Native local live recognizer and optional system audio, cross-app overlay/shortcut, exclusion/source checks immediately before acquisition and every provider dispatch. |

## One microphone in the app (#492)

`apps/desktop/src/microphone.ts` owns the microphone of a window. What uses it asks for a hold with its purpose (`recording`,
`captions`, `voice`, `talk`) after a press of the user. The meeting assistant gets what the captions hear and opens nothing. Speaking a
message ([below](#speaking-a-message-184)) is `voice`, and a [conversation](#a-conversation-without-hands-184) is `talk`. Its stream
has the sound of the speakers taken out where the engine can, so it is never shared with a recording: it goes with the conversation,
and whoever comes gets a new one.

| What happens | Before | Now |
|---|---|---|
| A recording and the captions at once | Each opened a microphone of its own. | One stream for both, where the engine takes a track (Chromium from version 135). WebKit, and so the Mac app, has no way to give its speech recognition a stream. There each still has one of its own, because help in a meeting that is being recorded is what the captions are for, and Solum says so before the press. The recording already tells when it hears nothing. One capture for both needs the native audio owner. |
| One of them stops | The other went on, with its own microphone. | The other goes on with the shared one. The last one to leave stops the tracks. A paused recording keeps it. |
| The permission is taken away | A recording ended only if the track did, and said that the microphone was gone. | Where the engine reports it (`permissions`), everybody ends at once and says why. A return of the permission starts nothing. |
| The device is gone (`ended`) | The recording ended and kept what it had. | The same, and the captions on the same stream end too. An engine with a microphone of its own has to report `audio-capture`; one that only ends takes what the system has in its next round (not tried on a Mac). |
| The device is muted, or another one is plugged in (`mute`, `devicechange`) | "no sound" after ten seconds. The recording stays with the device that it began with. | Unchanged. |
| The computer sleeps | A recording went on after it, and what came later moved up without a word. | It still goes on, because nobody ended it. How much is missing is said while it records and at the end. It is not cut into the sound, so the times of a transcript after it are that much too early. The captions go on after it with their next round. |
| Another workspace | Both ended. | Unchanged. |
| Incognito begins or ends | A recording ended, the captions listened on. A hidden window noticed only when it was shown again. | Both end, also in a hidden window that uses the microphone. The captions can be started again by hand in a session, because nothing of them is stored. |

Nothing starts again by itself after any of these ends. The owner is one per window: another window of Solum has its own, and
only the recording is held to one for all windows, by its lease in `solumd`. A window that only shows captions must not listen
itself.

What this does not do, and the native side has to: one capture for a recording and the on-device recognition on macOS, system
audio, lock, sleep and route changes from the system itself, the gain that other programs see, and a check on a packaged Mac app that
the indicator of the system goes off.

**A signed app.** Tauri switches the hardened runtime on for every build with a signing identity, also with the ad hoc one (`APPLE_SIGNING_IDENTITY=-`). There macOS gives the microphone only to an app with the entitlement `com.apple.security.device.audio-input`, and refuses it without asking otherwise, so `Entitlements.plist` has it. It allows nothing by itself: macOS still asks the user. A local build without an identity has no hardened runtime. The special signing for native capture has no entitlement at all, so the microphone does not work in it.

## Speaking a message (#184)

The microphone button of Home (`components/VoiceInput.tsx`) puts what is said into the message field while it is held. `voice.ts` says
when that begins and ends, `voiceText.ts` how the words are joined with what is there, and `voiceSpeech` in `speech.ts` is a second
recognizer beside the one of the captions, with the same engine and the same owner of the microphone. In the Mac app `macSpeech.ts` comes
before that: it hears the message and gives it to the helper that also transcribes recordings.

| Question | Answer |
|---|---|
| Where is the speech recognized? | On the Mac by its helper, if there is one and macOS allows it and has the language (`whereNow`, asked before every start and by the line in Settings). Else in the engine of the window, as for the captions. Only one that has the switch `processLocally`, says that the language is there and takes the switch counts as local. It is asked before every start. The recognition of WebKit, which the Mac app has, is not known to have that switch, so there Solum is expected not to promise it, whatever macOS does. |
| How does the helper of the Mac get it? | The microphone fills the memory of the window while the button is held. After that `POST /api/speech` gives it to `solumd` as one WAV of at most two minutes. The owner of the helper (`nativeSpeechOwner.ts`) writes it into a private folder of the workspace (`.solum-speech-…` as for a recording, `0700`, the file `0400`), has it recognized in pieces of at most a minute as a recording, and removes it on every end: words, failure, `Esc`, timeout (125 seconds), incognito, another workspace, and the end of `solumd`. After a crash the next start removes it, by the note that it has in `locks`. It is in no record, table, backup, export or log. |
| What does the user see? | “Listening” without words, then “Turning it into text…”. When a part could not be recognized, the rest is there, the note says so, and it is not sent. The same holds when something was written meanwhile. |
| And when the helper cannot? | The note says why in a sentence. For the permission of macOS it has the button of the meetings that lets macOS ask, or the way to System Settings, and nothing else, because the engine of WebKit needs the same permission. For a language, a recording that is transcribed just now, incognito, or a helper that does not work, the engine of the window can listen, under the next line. When that was allowed already, the note says while it listens that the sound may leave and why. Sound that was recorded for the helper never goes to another engine. |
| Who may use the route? | Only the packaged app for the workspace that it shows, as for a retry of a transcription. One message at a time, none while a recording is transcribed, and none in incognito. A recording that ends meanwhile waits for the message. One that is being recorded goes on, on the same microphone. |
| And where nothing can be promised? | Nothing is heard until the user allows it, once, beside the button or in Settings (`general.voiceElsewhere`, off at first, and a restore never switches it on). Never in private mode or for a chat that stays on this computer: a name cannot be taken out of a sound. |
| What ends it? | Letting go, or the next press after a short one. Also `Esc`, two minutes, a hidden window, another view, a window that loses the focus while the button is held, captions that begin, a recognition or a microphone that fails, and `solumd`, which is asked every three seconds. The microphone is closed at once. The engine of the window has two seconds for its last words, and the helper of the Mac the time that it needs. |
| What becomes of the words? | They are put at the cursor, after a syllable that is being composed. After `Esc`, and when incognito or another workspace begins, they are dropped. Only the user's own letting go can send, and only with `general.voiceSendOnRelease`. |
| A recording at the same time? | Both go on, as with the captions: one stream with the helper of the Mac or where the engine takes a track, else a second microphone and a line that says so. |
| The captions at the same time? | An engine has one recognition at a time. A press while the captions listen is refused, and captions that begin end the message. |

No sound is kept. Not there: a global shortcut, Quick Ask and the
timeline, and a cloud recognition of Solum's own. The recognizer of `native/macos-speech` takes finished files only, so
words while somebody speaks need a live one there. Tests have a made-up engine, microphone and helper; the packaged Mac app, its
questions for the microphone and the speech recognition, how long the helper takes, and real Korean, Japanese and English speech are
untested.

## A conversation without hands (#184)

The button beside the microphone (`components/TalkButton.tsx`) starts it with one press. `talk.ts` has the turns, `voiceEar.ts` says when
somebody begins and ends to speak, `speaker.ts` reads aloud and `spokenText.ts` makes a text for that out of an answer.

| Question | Answer |
|---|---|
| What is a turn? | Listening, thinking, speaking (if that is on), and listening again. The microphone is open while it listens and, for an interruption, while it speaks. It is closed from the end of a sentence until the answer. |
| When is a sentence over? | After 1.2 seconds without a voice. That is told from how loud it is, in this window and without any words: at least 0.2 seconds that are three times as loud as the room. The room is learned all the time, fast when it gets quieter and slowly when it gets louder, so a fan counts as a voice for ten or twenty seconds and then as the room. Where the engine of the window recognizes the speech, its words count as a voice too, because its own microphone can leave this one without sound. |
| Who recognizes it? | The same as for a [spoken message](#speaking-a-message-184), asked again before every turn, with the same refusals. In the Mac app the helper gets one WAV for each sentence, from 0.8 seconds before it began. |
| How is it sent? | With `send` of the chat, as a typed message and with what was in the field before. Nothing here knows a rule, a model or an approval. If the field was changed while somebody spoke, if nothing can be sent just now, if another answer is being made, if a part could not be recognized or after two minutes, the words are put into the message, are not sent, and the conversation ends. |
| Can a spoken "yes" allow something? | No. When a tool call, a proposed Task or a proposed job waits for the user, the conversation ends, the microphone closes and the note says to press the button. The next sentence is not heard at all. |
| What ends it? | `Esc`, the button, another view, incognito that begins or ends, another workspace, a recording or captions that begin, a window that nobody has seen for a minute, `solumd` that does not answer, a message without an answer, a microphone or recognition that fails, and three minutes without a word. A sentence that is not finished then is dropped. A message that was sent already is answered in the chat as always. It does not start beside a recording or the captions. |
| How are answers read? | With `speechSynthesis` of the window, which are the voices of the system. Off at first, and off again after a restore (`general.voiceAnswers`). An answer is read once it is complete, also where Home shows it while it is written, sentence by sentence. Marks, sources and pictograms are left out, and for code, a table, a bare link and a picture there is a word. Outside a conversation, only the answer to a message that has spoken words in it is read. |
| Which voice? | One with `localService`, in the language of the answer: the chosen one if it has that language, else one of the system. Any other could send the text to its maker, so without one nothing is read and the note says so. |
| How is it interrupted? | By speaking, by **Stop reading**, or by ending the conversation. For the time of the answer the microphone is asked to take out the sound of the speakers, and a voice has to be four times as loud as before it, twice as far above what is heard now as usual, and there for 0.4 seconds. |

Limits. With loud speakers beside a distant microphone, or in an engine whose echo cancellation does not take out this voice, the rest
of it can be louder than that, and Solum interrupts itself; a quiet interruption is not heard. Headphones help with both. The helper of
the Mac gets an interruption from its first word. The engine of the window starts to listen only then, so it can miss that word. The
numbers come from made-up sound. Somebody else in the room is heard as the user: Solum does not know voices. A screen reader that reads
the chat speaks at the same time as a spoken answer. There is no shortcut to start it, as there is none for the microphone button.

Tests have a made-up microphone, recognition and voice. The packaged Mac app is untried: whether WebKit takes its own voice out of the
microphone, whether that makes other sound of the computer quieter, how long the helper takes for each turn, and which voices there are.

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
