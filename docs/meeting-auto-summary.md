# Automatic local post-meeting completion (#13)

This lane is deliberately separate from native meeting detection/acquisition
(#354) and the native file speech executable (#301). It does not request OS
permissions, open a microphone, start a transcription process, or invoke a
model. The existing manual summary/model picker remains available.

Settings > Privacy & Security > Meeting automation offers **Off** (default)
and **Local sentence extraction**. No external model is available for
automatic completion in this slice. This choice authorizes local summary
processing only; it does not enable recording or transcription, and it does
not override Home/local-only or other privacy restrictions.

## Trusted completion contract

- `Recordings.stop(lease)` finalizes the actual owned recording in its existing
  transaction. Only a complete, non-empty sealed WAV with an exact owned lease
  and enabled setting enrolls a durable `meeting_completion` receipt. A
  recovered/abandoned recording, a generic Meeting record or a generic record
  edit does not enroll. No existing meeting is backfilled.
- The receipt binds the record's title/body/end time, attachment identity and
  size, actual physical sealed-file identity, workspace generation and a
  durable policy generation. Settings changes (including Off→On), restore,
  file replacement/deletion, and transcript/summary/title changes invalidate
  pending work. Safe Mode also prevents automatic completion. Restore resets the automatic-summary choice to Off; Off/cancel never resumes previous work automatically.
- The trusted future #301 host must independently obtain explicit local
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
  overhead of #301's maximum 120-second request. A restarted/interrupted host
  cannot create a second claim; an expired one fails closed and the user can
  proceed manually. No unattended retry is implied.
- Status/cancel endpoints expose no claim, digest or source path. They do not
  publish transcripts. The Meetings screen shows how far the transcription is,
  with **Stop**, and for each reason of a failure one sentence and what helps:
  **Allow speech recognition** (the only place that asks macOS, after a press),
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
personal data. They exercise default-off/enroll-only-owned, independent file
digest, concurrent single claim, restart/idempotence, cancellation and setting
ABA, edited/deleted source, workspace generation, malformed/empty/expired
result, durable summary/notice and no-summary outcome.

The native adapter that invokes #301 on an explicitly authorized, finalized
file and supplies the validated terminal response remains missing. Actual
macOS auto detection, microphone/system audio, transcription, Memory Hub
publication and packaged notification acceptance remain open. Do not describe
this as a working installed automatic meeting recorder/assistant.
