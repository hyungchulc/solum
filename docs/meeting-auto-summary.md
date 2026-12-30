# Automatic local post-meeting completion (#13)

This lane is deliberately separate from native meeting detection/acquisition
(#354) and the native file speech executable (#301). The integrated managed daemon can run that exact local helper after the verified normal recording finalizer. It never opens a microphone, silently asks for OS permissions, invokes an external model or uploads audio. The existing manual summary/model picker remains available.

Settings > Privacy & Security > Meeting automation offers **On** (default for a normal completed recording) and **Off**. An explicit Off stays Off; backup/restore and empty recovery persist Off. Automatic completion uses only authorized on-device Speech and local sentence extraction, never an external model. It does not start any recording or override Home/local-only or other privacy restrictions.

## Trusted completion contract

- `Recordings.stop(lease)` finalizes the actual owned recording in its existing
  transaction. Only a complete, non-empty sealed WAV with an exact owned lease
  and enabled setting enrolls a durable `meeting_completion` receipt. A
  recovered/abandoned recording, a generic Meeting record or a generic record
  edit does not enroll. No existing meeting is backfilled.
- The receipt binds the record's ID/end time, attachment identity and
  size, actual physical sealed-file identity, workspace generation and a
  durable policy generation. Settings changes (including Off→On), restore,
  file replacement/deletion, and manual transcript/summary changes invalidate
  pending work. Renaming or editing ordinary notes does not invalidate the exact source. Safe Mode also prevents automatic completion. Restore resets the automatic-summary choice to Off; Off/cancel never resumes previous work automatically.
- The trusted managed #301 host must independently verify current local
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
- The owner submits validated, bounded timed pieces from one immutable source. The helper returns plain on-device speech text, not diarization. Isolated missing pieces are explicitly marked and excluded from sentence extraction; three consecutive failures abort. The stored “Speech” label is a source label, not an identified speaker.
  The existing `pickedNotes` method extracts actual sentences into decisions,
  todos and key points without an AI call. If nothing stands out, the verified
  transcript is kept, but no summary-success notification is made.
- The verified transcript, local summary (if present), record change history
  and durable completion status commit in one SQLite transaction. Replaying a
  completed matching claim changes nothing. Manual text/summary is never
  silently overwritten. A claim expires after 150 seconds, including startup
  overhead of #301's maximum 120-second request. The exact claim is renewable between pieces. A restarted/interrupted host
  cannot silently replay an old claim; an expired one fails closed and the user can
  proceed manually. No unattended retry is implied.
- The working copy of the sound is in a private folder `.solum-speech-XXXXXX` of the workspace. Before it is made, a note in
  `locks` beside the database names it, and then the folder, each file and the running helper, each before there is sound in
  it or the helper is told where it is. The note is locked while solumd works with the copy. The end and Stop remove both. After a
  crash, the next start of solumd removes a copy whose note is free, whose helper has ended, and whose folder and files are
  exactly the noted ones. If the helper still runs, solumd looks again after a bit more than two minutes. Everything else
  stays, and "Check setup" says so without a name or path. The recording is never touched.
- Status/cancel endpoints expose no claim, digest or source path. They do not
  publish transcripts. The Meetings screen shows how far the transcription is,
  with **Stop**, and for each reason of a failure one sentence and what helps:
  **Allow speech recognition** (asks macOS, after a press; the microphone button of Home has the only other one, for a [spoken message](meeting-automation.md#speaking-a-message-184)),
  **Try again**, or another spoken language. Every start is of this one recording
  and only while the status says `canAsk`. A record without a completion row,
  such as an old one, gets no such offer. The window sends the language that is
  spoken (the one of the captions, else of the app) when a recording ends. The bell contains one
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
personal data. They exercise explicit Off/restore Off/enroll-only-owned, independent file
digest, concurrent single claim, restart/idempotence, cancellation and setting
ABA, edited/deleted source, workspace generation, malformed/empty/expired
result, durable summary/notice and no-summary outcome.

The managed native helper owner and segmented completion path have been exercised with synthetic WAVs and fake helper processes. Actual packaged macOS Speech attribution, recognition quality/speed, microphone/system audio, automatic meeting detection, Memory Hub publication and packaged notification acceptance remain separate hardware/installation gates. Do not describe
this as a working installed automatic meeting recorder/assistant.
