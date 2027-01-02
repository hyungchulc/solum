# Meetings by themselves (#13, #14, #15, #492)

How a recording begins and ends, whose sound is in it, and who has the microphone. What happens after it ends is in
[meeting-auto-summary.md](meeting-auto-summary.md), the captions over other apps in [native-captions.md](native-captions.md).

## Calls on a Mac (#13)

The Mac app can notice that a call has probably begun, offer to record it, record it by itself where the user has said so, and put the
sound of the call app under the microphone. Everything of it is off at first.

| Part | What it does |
|---|---|
| The helper (`solum-native-meeting --meeting-v1` in [`native/macos-capture`](../native/macos-capture/README.md)) | Tells which of the named programs have the microphone open (Core Audio, macOS 14.2 or later, no permission), and whether the screen is locked or dark. After `listen` it gives the sound of one program through ScreenCaptureKit. It is the program that also looks at the screen, in a file of its own because macOS takes [two processes of one file](native-capture-ingest.md#who-does-what) for the same one, and it checks who started it in the same way. |
| `callApps.ts`, `meetingWatch.ts` in the core | The apps that Solum knows, what the user has allowed, and when the use of a microphone counts as a call. |
| `nativeMeetingRuntime.ts` in solumd | Looks every three seconds, decides about each call once, and hears the call app for a recording that is being made. |
| `callSound.ts` | Puts the sound of the program under the microphone. |
| `MeetingNotice.tsx`, `recorder.ts` | The question, the recording and its end. The recording is the one that a press begins too: one microphone, one lease, one bar with one Stop. |

**A sign and no proof.** A call has probably begun when one of these apps has used the microphone for ten seconds, and is probably over
when it has not for twenty. The sound check of Zoom looks the same. So does a search by voice in a browser, and therefore nothing begins by
itself for a browser. An app that lets the microphone go while one is muted looks as if the call was over. No title of a window, no
calendar and no address of a page is looked at.

**What cannot be noticed.** Safari: its pages use the microphone in a process of the system that also serves other apps, Solum among them.
Apps that are not in the list. macOS before 14.2, and the settings say so.

### Each yes

| Choice | What it allows | What ends it |
|---|---|---|
| **Notice calls** | Looking, and asking whether to record. Nothing is heard for it. | The switch, or Security → What you have allowed. |
| **Record without asking**, for each app | A recording begins without a press and ends when the call is probably over. | The app's own button, and the switch above: on again, it brings none of these apps back. |
| **Record the sound of the others** | The sound of the call app in every recording of a meeting. | Its switch. |

They are one row (`meetings.watch`) that names the workspace and the folder as the disk knows it, as for
[the screen](native-capture-ingest.md#the-yes-of-the-user). A restore deletes it, and export and sync leave it out. Only the app can
change it, with its header. Agents, devices, plugins and jobs cannot.

### One call

1. solumd asks the helper only for apps that are not excluded. Nothing is asked while Solum is incognito. An app is excluded by the name
   that Solum has for it, by the identifier of its program, or by the name that macOS shows, such as `zoom.us` or `카카오톡`, as for the
   screen. Only the helper knows the last one and gives it with its answer, so such an app is asked for until its name is known. Then its use of the
   microphone is dropped before anything is made of it. An app for which macOS has no name is left out too.
2. The window offers **Record it** or **Not now**. What was decided holds until this call is over, also over a locked screen. Whoever
   records already is not asked, and not asked again when they end it. If notifications are allowed and Solum is not in front, one is
   shown. It does not say what it is about.
3. For an app that may be recorded without asking, the window takes the call first, and only the first window gets it. solumd looks at
   everything once more when the recording begins, because opening the microphone can take a while. The bar says that it began by itself.
   While captions, a spoken message or a conversation have the microphone, it asks instead.
4. When the call is over, a recording that began by itself ends. For any other one Solum only offers the end.
5. A recording that began by itself also ends when the screen is locked or dark, the app is excluded, a yes is taken back, or solumd
   starts again. It does not begin again in the same call. Incognito and another workspace end every recording, as before.
6. After a **Not now**, or a recording that ended before its call did, the next use of the microphone by the same app is only offered, until
   the user has said yes to one or the app has not used it for an hour. So an app that lets the microphone go while one is muted does not
   make Solum begin again by itself.
7. What was decided is kept only in the memory of solumd. After a start, and whenever nobody has looked for ten seconds, such as after
   sleep or incognito, a call that already goes on is only offered, also when the user had said no to it before. If the app was muted at
   that moment and had let the microphone go, Solum cannot tell the rest of that call from a new one.

A crash or a missing answer never begins a recording. What was recorded until then is kept, as for every recording.

### The sound of the others

It comes from ScreenCaptureKit with a filter for the one app. macOS cannot give a program only its sound permission in a way that Solum
could read: for a Core Audio tap, a denied permission is only silence. ScreenCaptureKit needs the permission "Screen & System Audio
Recording", whose state can be asked, and which Solum may have already for the screen. No output for pictures is added.

- It is heard only while a recording is made and only from the call app that uses the microphone. If there is none, solumd looks again every
  three seconds. It never takes the sound of the whole computer instead. In a browser it is the sound of all tabs. After a yes to a call it
  is only the app of that call, also when another one has the microphone too.
- The microphone says how long the recording is. solumd adds the sound of the program at the moment at which it was heard, before the piece
  is stored, so there is one file and pauses are pauses in both, to about a tenth of a second. For that the window says when the last sample
  of a piece was heard, and no piece goes over a pause. Nothing is stored apart from it.
- The bar says what is in the recording: **only the microphone**, **nothing heard from Zoom yet**, or **with the sound of Zoom**. The last
  one needs something else than silence.
- It ends with the recording, when the window has not been heard of for a minute, with a locked screen, sleep, incognito, an exclusion, the switch or the permission. The microphone goes on alone,
  the bar says so, and it does not come back in the same recording.
- With loudspeakers the others are in the microphone too, a few hundredths of a second later. Headphones avoid that.

### Not proved

The tests have an invented helper over real pipes, a real solumd and the real window code. The Swift code is only compiled and tested
without a microphone on a Mac of GitHub. Untried are: which names real apps have in Core Audio, whether the helper of a browser counts as
that browser for ScreenCaptureKit, FaceTime (its sound comes from a service of the system), whether a hidden window may begin a recording,
and how well both sounds fit together over an hour.

## One microphone in the app (#492)

`apps/desktop/src/microphone.ts` owns the microphone of a window. What uses it asks for a hold with its purpose (`recording`,
`captions`, `voice`, `talk`) after a press of the user. The meeting assistant gets what the captions hear and opens nothing. Speaking a
message ([below](#speaking-a-message-184)) is `voice`, and a [conversation](#a-conversation-without-hands-184) is `talk`. Its stream
has the sound of the speakers taken out where the engine can, so it is never shared with a recording: it goes with the conversation,
and whoever comes gets a new one. All others tell the engine to leave that, because one that is not told does it. WebKit then opens the
microphone as one unit with the speakers, and macOS refuses that for an aggregate device made in Audio MIDI Setup (error -10851): the
stream is there and ends at once.

| What happens | Before | Now |
|---|---|---|
| A recording and the captions at once | Each opened a microphone of its own. | One stream for both, where the engine takes a track (Chromium from version 135), and in the Mac app, where its [helper](#the-captions-of-the-mac-app-492) recognizes the speech. The engine of WebKit takes no stream. It is used only where the helper cannot do it, after a yes, and Solum then says before the press that it opens the microphone once more. |
| One of them stops | The other went on, with its own microphone. | The other goes on with the shared one. The last one to leave stops the tracks. A paused recording keeps it. |
| It opens and ends before any sound | The next try was the same one again, without an end, and the button said that it listens. | This holds for one that ends within five seconds. A conversation goes on without taking the speakers out, and remembers that for this device. Everybody else gets it once more, six times at most, a second apart, and then the user reads that no sound came. |
| The permission is taken away | A recording ended only if the track did, and said that the microphone was gone. | Where the engine reports it (`permissions`), everybody ends at once and says why. A return of the permission starts nothing. |
| The device is gone (`ended`) | The recording ended and kept what it had. | The recording and the captions go on with the one that the computer has then, and say which one that is. Solum tries six times, a second apart. If there is none, or the answer is no, they end and keep what they have. The moment without a microphone is silence in the recording, with the sound of the others at its place. If it was longer than five seconds, it is not in the recording, as after a sleep, and that is said. A spoken message goes on too, and is not sent by itself, because a moment of it is missing. A conversation ends. An engine with a microphone of its own has to report `audio-capture`; one that only ends takes what the system has in its next round (not tried on a Mac). |
| The list of devices changes (`devicechange`) | Nobody looked. | A device that is not in the list any more counts as gone, also when nobody said so. One that is only new changes nothing: the recording stays with the one that it has. |
| Nothing comes from the device, not even silence | The missing time was said. | After ten seconds it is opened once more, and the missing time is still said. The sound of the others in that time is missing too. |
| The device is muted | "no sound" after ten seconds. | Unchanged. |
| The computer sleeps | A recording went on after it, and what came later moved up without a word. | It still goes on, because nobody ended it. How much is missing is said while it records and at the end. It is not cut into the sound, so the times of a transcript after it are that much too early. The captions go on after it with their next round. |
| Another workspace | Both ended. | Unchanged. |
| Incognito begins or ends | A recording ended, the captions listened on. A hidden window noticed only when it was shown again. | Both end, also in a hidden window that uses the microphone. The captions can be started again by hand in a session, because nothing of them is stored. |

Nothing starts again by itself after any of these ends. Going on with another device is no new start: it is the same hold, and it ends with the last who has it. The owner is one per window: another window of Solum has its own, and
only the recording is held to one for all windows, by its lease in `solumd`. A window that only shows captions must not listen
itself.

The [sound of the others](#the-sound-of-the-others) is no second microphone: the helper never opens one. What is missing on the native
side: words while somebody still speaks, lock, sleep and route changes from the system itself, the gain that other programs see, and a check on a packaged Mac app that
the indicator of the system goes off.

**A signed app.** Tauri switches the hardened runtime on for every build with a signing identity, also with the ad hoc one (`APPLE_SIGNING_IDENTITY=-`). There macOS gives the microphone only to an app with the entitlement `com.apple.security.device.audio-input`, and refuses it without asking otherwise, so `Entitlements.plist` has it. It allows nothing by itself: macOS still asks the user. A local build without an identity has no hardened runtime. The special signing for native capture has no entitlement at all, so the microphone does not work in it.

## The captions of the Mac app (#492)

`macCaptions.ts` has the shape of the engine of a browser, so `speech.ts` uses it like one. It listens to the shared stream, and gives
what is said to the helper of the Mac in pieces, by the same route as a [spoken message](#speaking-a-message-184). A piece ends with a
pause of 1.2 seconds, after four seconds with a pause of 0.3 seconds, and after fifteen seconds at the quietest moment of the last five. No
sound of speech is dropped between two pieces. While something is said or waits, the captions show "…".

- One piece at a time, in their order. While the helper writes down a recording, what is said waits. When more than eight pieces wait, the
  oldest one is left out. "[…]" stands for what was left out or not understood. Noise without words gives no line.
- Three requests without an answer, or a no of macOS, end the listening with the reason.
- Not in incognito, because the helper needs the sound in a file for a moment.

The words come later than from an engine that hears them live, by the pause and the time of the helper. How long that is, and how much it
costs the Mac in an hour, was not tried.

**Excluded apps (#15).** While the captions of the Mac app listen and the list of excluded apps is not empty, the page asks twice a second
which app is in front (`app_in_front`, NSWorkspace, no permission, and nothing of its windows). A line goes by the apps that were in front
while it was said, however late its words come. If one of them is on the list, the line stays on the screen, and no model gets it. The names are
only in the memory of the page (the last 1000 changes), and go when nobody listens.

- The page keeps with each piece when it was heard, also when it waits for the helper for minutes. A piece has 0.8 seconds before the first
  word and the pause after the last one, and between two looks both apps count, so an app that comes or goes within about a second and a half
  of the words counts for them too.
- The engine of a browser does not say when something was said. There all counts from two seconds before the line before it came. If that
  engine is later than this, an app from the time between is missed. An app that is in front for less than half a second can be missed
  everywhere.
- What is not known is left out too, and the line says so: a look that fails or has no answer for three seconds, and a sleep. The next look
  goes on. In a Mac app where it never works, no line goes to a model while the list has an app. Outside of the Mac app nobody can say
  which app is in front, so there nothing is left out, and nothing promises it.
- `solumd` gets these lines as `apart` ones, because an excluded word can begin in one of them and go on in the next. It looks for the words
  as it was said, and as it reads without these lines. Between two lines that go out, the model reads "(kept back by the user)" in the place
  of each one that stays here, also of one with an excluded word.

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
| Which key? | `general.voiceShortcut`, `Cmd/Ctrl+D` at first, as for the button: held down, or a short press until the next one. It works everywhere in Solum, except under a window in front. Where no microphone button is in view it opens the chat, and the button there begins (`speakSoon`). Letting go of any of its keys ends it, because a Mac says nothing of a letter that is let go of under Command. Something else that already has the keys keeps them. |
| And when the helper cannot? | The note says why in a sentence. For the permission of macOS it has the button of the meetings that lets macOS ask, or the way to System Settings, and nothing else, because the engine of WebKit needs the same permission. For a language, a recording that is transcribed just now, incognito, or a helper that does not work, the engine of the window can listen, under the next line. When that was allowed already, the note says while it listens that the sound may leave and why. Sound that was recorded for the helper never goes to another engine. |
| Who may use the route? | Only the packaged app for the workspace that it shows, as for a retry of a transcription. One message at a time, none while a recording is transcribed, and none in incognito. A recording that ends meanwhile waits for the message. One that is being recorded goes on, on the same microphone. |
| And where nothing can be promised? | Nothing is heard until the user allows it, once, beside the button or in Settings (`general.voiceElsewhere`, off at first, and a restore never switches it on). Never in private mode or for a chat that stays on this computer: a name cannot be taken out of a sound. |
| What ends it? | Letting go, or the next press after a short one. Also `Esc`, two minutes, a hidden window, another view, a window that loses the focus while the button is held, captions that begin, a recognition or a microphone that fails, and `solumd`, which is asked every three seconds. The microphone is closed at once. The engine of the window has two seconds for its last words, and the helper of the Mac the time that it needs. |
| What becomes of the words? | They are put at the cursor, after a syllable that is being composed. After `Esc`, and when incognito or another workspace begins, they are dropped. Only the user's own letting go can send, and only with `general.voiceSendOnRelease`. |
| A recording at the same time? | Both go on, as with the captions: one stream with the helper of the Mac or where the engine takes a track, else a second microphone and a line that says so. |
| The captions at the same time? | An engine has one recognition at a time. A press while the captions listen is refused, and captions that begin end the message. |

No sound is kept. Not there: a key for other apps, where Quick write puts what is said, and a cloud recognition of Solum's own. The recognizer of `native/macos-speech` takes finished files only, so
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
| How is it interrupted? | By speaking, by **Stop reading**, or by ending the conversation. For the time of the answer the microphone is asked to take out the sound of the speakers, and a voice has to be four times as loud as before it, twice as far above what is heard now as usual, and there for 0.4 seconds. A microphone that only works with the sound of the speakers in it stays closed while an answer is read, so there only the buttons interrupt. |

Limits. With loud speakers beside a distant microphone, or in an engine whose echo cancellation does not take out this voice, the rest
of it can be louder than that, and Solum interrupts itself; a quiet interruption is not heard. Headphones help with both. The helper of
the Mac gets an interruption from its first word. The engine of the window starts to listen only then, so it can miss that word. The
numbers come from made-up sound. Somebody else in the room is heard as the user: Solum does not know voices. A screen reader that reads
the chat speaks at the same time as a spoken answer. There is no shortcut to start it, as there is none for the microphone button.

Tests have a made-up microphone, recognition and voice. The packaged Mac app is untried: whether WebKit takes its own voice out of the
microphone, whether that makes other sound of the computer quieter, how long the helper takes for each turn, and which voices there are.
