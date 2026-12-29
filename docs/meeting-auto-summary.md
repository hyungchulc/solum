# Automatic local post-meeting completion (#13)

When a recording of Solum ends normally, `RecordingSpeech` in solumd transcribes it on this computer, and the
transcript and a local summary are saved together. No model and no service gets the sound or the text. The manual
summary with a model of one's choice stays as it was.

Settings > Privacy & Security > Meeting automation has **Transcript and summary after a recording**: **On** (default)
or **Off**. It does not start a recording and does not detect meetings (#354).

## Transcribing a recording

- `packages/core/src/meetings/recordingSpeech.ts` starts `solum-local-speech-file` (#301), which the packaged app names in
  `SOLUM_SPEECH_HELPER`. It has to be a plain executable file that only its owner can change. Without it nothing starts,
  and the page says so.
- The helper takes 120 seconds at most for one file. So the sound is cut into pieces of 20 to 60 seconds that end in a
  pause, one start of the helper each. This also gives each line its time. The pieces are in a private temporary folder
  and are deleted after each step. The recording is only read.
- A piece that fails twice becomes one marked line in the transcript. Three in a row end the work.
- One recording at a time. After a restart of solumd, what was at work begins again from its start.
- The language is the one of the captions setting, or else of the app. The page can choose another one.
- Only the app itself can ask for speech recognition (`request_speech_recognition`), and only after a press on the page of
  the meeting. Until then the recording waits with `problem: "permission"`. After a yes, everything that waits goes on.
- `POST /api/records/:id/auto-summary/start` begins for a recording that was cut off, was stopped, failed, or was made
  while the setting was off. It never replaces a transcript or a summary that is there.

## Trusted completion contract

- `Recordings.stop(lease)` finalizes the actual owned recording in its existing
  transaction. Only a complete, non-empty sealed WAV with an exact owned lease
  and enabled setting enrolls a durable `meeting_completion` receipt. A
  recovered/abandoned recording, a generic Meeting record or a generic record
  edit does not enroll. No existing meeting is backfilled; the user can ask for each on its page.
- The receipt binds the record's end time, attachment identity and
  size, actual physical sealed-file identity, workspace generation and a
  durable policy generation. Settings changes (including Off→On), restore,
  file replacement/deletion, and a transcript or summary from elsewhere invalidate
  pending work. The name and the notes can change meanwhile, and stay. What the user asked for on the page
  does not depend on the setting. Safe Mode also prevents automatic completion. A restore never switches on what was Off before it; Off/cancel never resumes previous work automatically.
- The trusted #301 host must independently obtain explicit local
  transcription consent and OS authorization, custody an immutable canonical
  snapshot of the *exact* finalized recording, and verify its SHA-256. It calls
  internal `MeetingCompletion.claim(recordId, sourceDigest, authorizedOnDevice,
  now, signal)`. The core independently hashes the actual sealed file outside
  the SQLite write transaction, then rechecks the source and consent under lock.
  One claim wins even across processes. Only its matching opaque claim, source
  digest and terminal result may complete; there is no public transcript-result
  endpoint. The host must still verify the actual child, stdout EOF/version,
  single terminal envelope, output bounds, exit status, unchanged immutable
  snapshot and current local transcription permissions before calling
  `complete(claim, terminal, stillAuthorizedOnDevice)`. No generic record update
  or fabricated window evidence is treated as a transcript.
- The core accepts only the #301 v1 complete `transcribed` result, not a
  partial, malformed, failed, cancelled, timed-out or oversized result.
  #301 currently gives plain speech text, not timestamps or diarization;
  the stored “Speech” label is a source label, not identified speaker.
  The existing `pickedNotes` method extracts actual sentences into decisions,
  todos and key points without an AI call. If nothing stands out, the verified
  transcript is kept, but no summary-success notification is made.
- The verified transcript, local summary (if present), record change history
  and durable completion status commit in one SQLite transaction. Replaying a
  completed matching claim changes nothing. Manual text/summary is never
  silently overwritten. A claim expires after 150 seconds, including startup
  overhead of #301's maximum 120-second request, and is renewed before each
  piece. An expired one fails closed and the user can try again on the page.
- Status/cancel endpoints expose no claim, digest or source path. They do not
  publish transcripts. The Meetings screen can show waiting/transcribing,
  cancellation/failure or local summary completion. The bell contains one
  durable notice ID only after a successful summary commit. A separate atomic
  claim allows at most one popup/OS announcement attempt across windows and
  restarts; OS delivery remains best effort and obeys existing device-local
  notification consent. No meeting title/transcript reaches the OS notification
  adapter (it receives only an existing generic notice). If delivery fails,
  the durable bell item is still available. Old restored-workspace receipts
  are not reannounced.
- Export includes completion state and timestamps only; internal claims,
  source fingerprint/digest and notification bookkeeping stay behind.

## Verification boundary

Synthetic tests use a disposable One DB and tiny invented PCM byte fixtures
through the real recording finalizer, not a microphone, captured meeting or
personal data. They exercise default-off/enroll-only-owned, independent file
digest, concurrent single claim, restart/idempotence, cancellation and setting
ABA, edited/deleted source, workspace generation, malformed/empty/expired
result, durable summary/notice and no-summary outcome.

`recordingSpeech.test.ts` uses invented waves and a stand-in for the helper. Not tried yet on a Mac: the real recognizer
on a real recording, how good and how fast it is with these pieces, and whether macOS counts the helper as part of
Solum for the speech permission. macOS auto detection, system audio and speaker names remain open.
