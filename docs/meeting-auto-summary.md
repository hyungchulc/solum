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
- A sound or a film that was recorded elsewhere (**Add a recording**, `POST /api/recording/file`)
  becomes the same kind of recording. Solum makes the WAV of its own recordings of it on this
  computer, with the helper of the Mac app or, without that, of a WAV only. The meeting, its
  sound and its enrollment are one transaction (`addRecording`), and the original is not kept.
  Four hours are the most, as for a recording.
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
  todos, open questions and key points without an AI call. If nothing stands out, the verified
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
- On Windows and Linux, and on a Mac without the helper of the app, whisper.cpp does the same work ([below](#windows-and-linux-with-whispercpp-828)).
- Status/cancel endpoints expose no claim, digest or source path. They do not
  publish transcripts. The Meetings screen shows how far the transcription is,
  with **Stop**, and for each reason of a failure one sentence and what helps:
  **Allow speech recognition** (asks macOS, after a press; the microphone button of Home has the only other one, for a [spoken message](meeting-automation.md#speaking-a-message-184)),
  **Try again**, or another spoken language. Every start is of this one recording
  and only while the status says `canAsk`. A record without a completion row,
  such as an old one, gets no such offer. The window sends the language that was
  chosen for captions or for voice input when a recording ends. Without one, Solum finds
  out: the helper recognizes the first words in up to three languages, those that the Mac
  prefers and the one of the app, and the one that it understands best is kept for the rest
  while that stays so. The bell contains one
  durable notice ID only after a successful summary commit. A separate atomic
  claim allows at most one popup/OS announcement attempt across windows and
  restarts; OS delivery remains best effort and obeys existing device-local
  notification consent. No meeting title/transcript reaches the OS notification
  adapter (it receives only an existing generic notice). If delivery fails,
  the durable bell item is still available. Old restored-workspace receipts
  are not reannounced.
- Export includes completion state and timestamps only; internal claims,
  source fingerprint/digest and notification bookkeeping stay behind.

## Windows and Linux, with whisper.cpp (#828)

Solum brings neither the program nor a model. `localSpeech.ts` looks for both, and `DaemonSpeechOwner` does everything else as with the
helper of the Mac: the private copy, its note, pieces of at most a minute, the claim, Stop, incognito, and the end of `solumd`.

- **The program** is a `whisper-cli` on the PATH or in the usual places, or in the folder that the window names. Solum looks for it by its
  files alone. Before the yes it starts nothing: not when `solumd` starts, not when the settings or a meeting are opened, and not for a recording. The older
  name `main` counts only when the file itself has the words of whisper.cpp in it.
- **The yes.** The window shows the whole path, and only **Use this program** beside it starts the program, first with `-h`. When that does
  not name every option that Solum uses, there is no yes and the window says so. Otherwise the path, the SHA-256 of the file and what it can
  do are kept (`speech.program`), so a later start of `solumd` does not ask it again. Another file at that place, also a newer version, or
  the same one at another place needs a new yes, and one that comes earlier on the PATH changes nothing. The yes names the workspace and its
  folder on this disk. A restore brings it back nowhere, and no export and no sync has it. **Stop using this program**, or **Take back** in Security
  → What you have allowed, ends it, also for a recording that is being transcribed.
- **Who else could change it.** Solum refuses a program when somebody else could change the file or a folder on its way, and says which one,
  also after the yes. On macOS and Linux all of them have to belong to the user or the system, and only the user may write there. Two groups
  do not count as somebody else: the user's own one on Linux with nobody else in it, and the administrators of a Mac, who can change every
  file anyway and to whom Homebrew gives its folders. Further up, a shared folder like `/tmp` is fine, where nobody can replace what is not
  theirs, but not when the program is right in it. Windows does not tell Solum who may write where. By default only the user and
  administrators can in the folder of the user and in `Program Files`, so a program is used there, and refused everywhere else. Rights that
  somebody has changed there by hand are not seen, and neither are extra access lists of macOS.
- **What the yes does not cover.** The libraries beside the program (`libwhisper.so`, `ggml.dll` and such) are not part of the SHA-256. In a
  folder that only the user can write to, only the user's own programs can change them.
- **The model** is one of two: `large-v3-turbo` packed (574 MB) or `small` packed (190 MB). Solum gets it from
  `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/`, after a press on the button with its size. That site sends on to its own
  stores; every step has to be https at `huggingface.co` or `hf.co`. The size and the SHA-256 are in the code (`speechModels.ts`), and a file
  that is another one is thrown away. A model without a checksum is neither offered nor used. A file that somebody puts into
  `speech-models` by hand counts by the same check. It needs its room first, can be stopped, and goes on where it stopped, also after a
  restart. Nothing begins by itself or in incognito.
- **One piece** is `whisper-cli -m ../speech-models/… -f piece.wav -l … -oj -of words -np`, started in the private folder. All names are
  seen from there and are ASCII, because on Windows whisper.cpp gets its arguments in the old code page of the system. The words come as
  UTF-8 in `words.json`, which is made and noted before, and goes after each piece. Nothing that the program prints is kept. It gets no
  proxy, no key and no address. It works on local files only; Solum does not cut it off from the network by force.
- **Time.** A piece has ten minutes, the claim is renewed meanwhile, and all of it twelve times the length of the recording, but eight hours
  at most. A piece that fails is tried once more without the graphics card. For a piece of nothing but silence nothing is started.
- **Language.** The one that somebody chose, for captions, for voice input or for this recording. Without one, whisper.cpp finds out by
  itself, for each piece.
- **The end.** Stop, incognito, another workspace and the end of `solumd` end the program with all that it has started. When `solumd` itself
  is killed, the program still ends its piece, and the next start removes the copy after that.
- Spoken messages and Quick write do not use it: they need an answer at once.
- It was tried with a made-up `whisper-cli` alone, on Linux. No real whisper.cpp, model, Windows or recording of a voice was used yet.

whisper.cpp and the models are under the MIT licence: [whisper.cpp](third-party/whisper.cpp-MIT.txt), [models](third-party/whisper-models-MIT.txt).

## What follows from a summary (#493)

Everything is in the text of the record, so the user can edit it, and the search, the history, the export, sync and the
citations of Home have it without a table or a column of its own:

```
**To do**

- [ ] Send the offer · Who: Bob · Due: 2027-01-01 (inferred) · [01:05] [02:00]
- [ ] Book a room · not found in the recording
```

- `meetings/notes.ts` writes and reads these lines, with the words in each language of the app. `[01:05]` is a line of the
  transcript by its time, and `[#12]` one by its number when the transcript has no times. The app makes a button of a place
  only while the transcript has that line. Summaries from before have none of it and are shown and used as they were.
- A model gets the lines with their numbers and answers with the numbers. A number that is not in the part it read is dropped,
  and an item without any is written as "not found in the recording". A model can still name a line that has little to do with
  the item; the press on it is how a user finds that out.
- A person is kept only when the transcript or its speakers have the name, and marked as inferred when the named lines do not
  have it. A deadline is kept only in words that were said. `meetings/spokenDay.ts` works out the day from them and from the day of the
  meeting in the time zone of the schedule, so no model is told when the meeting was. "Friday" and the like are marked as inferred;
  "next week", two days at once or a day that was over give no date.
- An answer of texts alone, as smaller models give it, is taken as before, without places.
- Lines with words that the user excludes go to no model, as in the live captions, and the app says how many those were.
- A tick in the summary, a task, or "Tick the rest" deals with an item. The `meeting_summary` notice says how many to-dos and
  questions are left, and is over when none is. A summary that the user has saved has the same notice, only behind the bell,
  while an item with a box is open and the record was changed in the last 30 days.
- A task gets the person as a property and the date as its due date, as they stand in the summary or as the user has changed
  them before. Its key is made of the words of the to-do alone, so another date or place makes no second task. A to-do of a new
  summary in other words, from the same moment as a task, is not ticked by itself.

## Verification boundary

Synthetic tests use a disposable One DB and tiny invented PCM byte fixtures
through the real recording finalizer, not a microphone, captured meeting or
personal data. They exercise explicit Off/restore Off/enroll-only-owned, independent file
digest, concurrent single claim, restart/idempotence, cancellation and setting
ABA, edited/deleted source, workspace generation, malformed/empty/expired
result, durable summary/notice and no-summary outcome.

The managed native helper owner and segmented completion path have been exercised with synthetic WAVs and fake helper processes. Actual packaged macOS Speech attribution, recognition quality/speed, microphone/system audio, automatic meeting detection, Memory Hub publication and packaged notification acceptance remain separate hardware/installation gates. Do not describe
this as a working installed automatic meeting recorder/assistant.
