# Recording the screen on a Mac

Part of #11. Solum records the whole screen in use, as Reprise does: a picture of the display, below the menu bar, and the text that macOS's own recognition reads in it, on the Mac. This page says how the parts work together, what each of them checks, and what is not proved. The words for users are in Settings → Privacy & Security → Capture of the screen.

## Who does what

1. **The app** (`managed_daemon.rs`) finds the helper at its fixed place in its own bundle, `Contents/Resources/capture/bin/solum-native-screen`, and gives solumd the path in `SOLUM_CAPTURE_HELPER`, as it does with the helper for speech. It has no other part in a recording.
2. **solumd** (`nativeCaptureRuntime.ts`, `nativeCaptureOwner.ts`) decides when a picture is taken, starts the helper itself over two anonymous pipes, and is the only one that stores. Without the path, such as in a browser or on another system, `GET /api/capture` says `supported: false`, and there is no switch.
3. **The helper** ([`native/macos-capture`](../native/macos-capture/README.md)) looks which display is in use, asks macOS for its pixels and reads the text. It keeps nothing, writes no file and ends with its pipe.

**There is one helper that looks at the screen, never two at the same time.** ScreenCaptureKit gets its pictures from a service of macOS (`replayd`), and that knows a program by the path of its file. Two processes of one file throw each other out of it without an end. Afterwards the service goes on judging that file by the first of them, which has ended, and refuses every picture to each later process, until the service itself starts again. So the recording and every [question about the screen](native-timeline.md#draw-and-ask-954) use the same process, solumd waits until the last one has gone before it starts the next, and [the sound of a call](meeting-automation.md#calls-on-a-mac-13), which goes on beside both, comes from the same program in a file of its own (`solum-native-meeting`). A look at the permission alone never reaches that service and may have a process for itself.

There is no socket, port, key or file that leads to the helper or to the writer. Another program that solumd starts gets neither pipe. A test on Linux compares what such a program has open with what solumd has open.

## The yes of the user

- `PATCH /api/capture` with `{ on: true }` is the only way to a yes (`packages/core/src/capture/captureConsent.ts`). It needs the header that no other website can send. The setting `connections.repriseCaptureEnabled` alone, from a restore, an older version or the settings route, is none.
- The yes (`capture.consent`) names the workspace, the folder as the disk knows it, and the time. It also names what it is a yes to (`scope: "display"`). In a restored workspace, on another computer or in a copy of the folder it does not count. Restore deletes it, and export and sync leave it out.
- **A yes from before the whole display was recorded names one window only.** Such a workspace waits (`state: "waiting"`, `why: "scope"`) and records nothing until the person says yes once more, in one line in Settings or in the empty Timeline. A pause that was set before the question stays after the answer.
- Switching the setting off by any way ends the yes in the same step, with triggers in the database.
- A pause is part of the yes, so it stays over a restart. Without a pause, a recording goes on by itself when Solum starts again.

## One picture

1. `prepare`: solumd sends the rules of this moment. The helper asks macOS for the permission without a question to the user, and answers with the display in use, the app and window in focus, and an inventory of the apps and window titles that remain in the picture, or with nothing. Nothing is there while the screen is locked or asleep, after five minutes without a key or the mouse (the first one brings it back), while Solum in front (its main window, Timeline or Quick Ask), while an excluded app is in front, while a window with an excluded title is anywhere on that display, and while no ordinary window is on screen.
2. `NativeCaptureWriter.begin` checks the yes, incognito, the room on the disk, the password field and the exclusions, and gives a ticket for exactly this display and inventory.
3. `capture`: the helper checks the display, the rules, the permission and the password field once more and sends `revalidate`. Only after the `grant` of solumd it asks macOS for the pixels of the whole display (`SCContentFilter(display:excludingApplications:exceptingWindows:)`). Solum itself, Notification Center (where every banner is drawn) and the apps the rules exclude are cut out of the picture; an excluded app that macOS does not let the helper cut out stops the whole picture. An excluded app that is only beside or behind another one is cut out, and the rest is recorded. The menu bar is cut off the picture and the text, unless a full-screen window covers the top edge.
4. With several displays, the helper records the display that holds the focused window. When the person has scrolled or clicked on another display more recently than they typed, over a window of another app, that display and that app are recorded instead. The pointer moving alone is not enough.
5. It checks the same things right after the pixels. If something is different, nothing is sent. A screen without a changed pixel below the menu bar since the last one read is answered `unchanged`, with neither a picture nor a text. Otherwise it sends the picture at once as `frame` (the HEIC below the menu bar, its time and the same context), before it reads the text. `NativeCaptureWriter.commitPicture` takes the ticket once, checks everything as `begin` did and stores the `capture` record with its title and picture and no text yet; the file is written only after a first full check, and the record and the entry of its picture are made in one transaction in which all is checked a last time. So the picture is in the Timeline while macOS still reads the text, which can take a minute on a busy Mac.
6. Then it reads the text and checks the same things once more. If something is different, nothing more is sent. The title may change on the way, such as with a spinner, as long as the rules allow the new one. The terminal `sample` carries the text only, with no picture.
7. `NativeCaptureWriter.attachText` checks everything again, now also the words in the text, and takes out keys and passwords before it writes the text into the stored capture. When anything says no — an excluded word, a change of the rules or of the permission, a password field, another screen, or a text that came too late — the whole capture goes, its picture and its file too: nothing of a refused capture stays. When the picture could not be made small enough to fit the pipe, no `frame` is sent and the terminal `sample` is stored whole by `NativeCaptureWriter.commit` as before. Triggers count each change of a rule, so a rule that was changed and changed back in between ends the ticket too.

The wire is one JSON object on a line, with at most 1 MB to the helper and 12 MB from it. A `prepare` with `question` is for one picture that somebody asked for with a key, to [draw on it and ask](native-timeline.md#draw-and-ask-954): of the display with the point in it or the one under the pointer, also while Solum is in front and then with Solum's ordinary windows, as JPEG and for the memory only. The same helper does both, and neither changes what the other has read before. It takes the next request as soon as a picture is on its way, while it still reads the text, so nobody waits for the text of somebody else. The words of `privacy.excludeNotificationKeywords` keep a screen out of the recording and refuse no question: who asks has the screen in front of them. The helper ends at a request that it does not know, and solumd ends the helper at an answer that is late, too long or not expected. A window without a title is recorded: its `windowTitle` is empty and the record is kept under the name of its app.

What is stored is a `capture` record (`source: solum-native-screen`, provenance `ocr`) with app, title, text and time, and a HEIC picture at quality 0.85 with every pixel of the display below the menu bar, as Reprise stores one. It is made to fit at most 4 MB on one line of the pipe: the quality goes down first and only then the size, and a Mac that cannot encode HEIC gets a JPEG instead. The picture is stored first and the text joins it when it has been read. It is an ordinary capture from then on: the Timeline, the search, bookmarks, exclusions, the days to keep, smaller old pictures, the storage view, deletion and backups treat it like one of an import. No memory page is made of it.

The pause between two pictures is `connections.captureIntervalSec` (3 seconds unless changed, as in Reprise; a workspace from before takes the new default once through #939). Without permission, solumd waits 30 seconds, then doubles the pause up to 5 minutes. A fresh permission check can wake it immediately. Once allowed, the helper prepares text recognition on a synthetic picture before requesting any window or pixels. This step holds no grant and has no picture timeout. The recording limits still apply to every real picture. After a helper that failed, it waits 15 seconds, then twice as long each time, up to 5 minutes. A picture that everything allows and macOS does not give is told as `failed` and not as a screen that was left out, and the third one in a row counts as a helper that failed. After two minutes without a picture there is a notice (`capture_delayed`, with `failed` when nobody but Solum can do anything about it).

## The permission of macOS

- macOS asks for the permission of the app that is responsible for a process. For the helper that is Solum, because the app started solumd and solumd started the helper. **The permission counts for Solum and for every program that Solum starts**: the AI programs, tool servers and plugins too. macOS has no way to give it to the helper alone in this structure. The settings say so beside the permission.
- `POST /api/capture/permission` with `{ ask: true }` lets macOS ask. macOS asks once; after a refusal only the System Settings help. With `{ ask: false }` it only looks. Each look starts a helper of its own, because a running process can keep an old answer.
- Accessibility is not needed.

## Builds without a paid signature

Before the helper looks at anything, it checks its own place (`<app>/Contents/Resources/capture/bin/solum-native-screen`, and `solum-native-meeting` for the sound of a call), that its parent is the Node of the same app, and that the parent of that is the program of the same app. If not, it ends with 3. solumd looks before each start that the file is still the one that it found at its own start.

With an ad-hoc signature, that is all there is, and it cannot prove who made the files:

- A changed copy of the whole app would pass the check of the helper. It would not have the permission, because macOS ties the permission to the code of the app that the user allowed.
- For the same reason, **macOS asks again after each new ad-hoc build**. The old entry can still look switched on in the System Settings; switching it off and on again, or removing it, helps.
- A program of the same user that may change files inside the installed app could change solumd or the helper in place. Nothing here stops that, and it is so for every other permission of Solum as well.

With a team (`SOLUM_CAPTURE_SIGNING_TEAM_ID` or, for one Mac, `SOLUM_CAPTURE_LOCAL_DEVELOPMENT_TEAM_ID` at build time), the helper also checks the signatures of itself, of the Node and of the app against that team. It comes on top and replaces no other check. See [the build](daemon-packaging.md#local-headless-macos-bundledmg-no-finder-automation).

## Password fields

- macOS, Safari and the common browsers switch on secure input for a password field, and everybody can ask for that without a permission (`IsSecureEventInputEnabled`). That is what the helper goes by.
- If Solum has Accessibility access, the helper checks the front app’s permission and asks for the focused control’s role and subrole, without reading its value or name. Each request has a 0.15 second timeout. When [only some apps are allowed](quick-write.md#permissions-of-macos), a denied app or missing focused control counts as unknown. A timeout, a change of app or an unreadable role also counts as unknown. The default password rule skips those captures.
- `privacy.skipSecureFields` (on) leaves the whole capture out then. The helper and the writer both go by it. Only a number is kept (`capture.skippedSecureFields`).
- An app that draws its own field and tells nobody is not noticed. An app that keeps secure input on all the time, such as Terminal with Secure Keyboard Entry, is never captured.

## Incognito and a full disk

While Solum is [incognito](incognito.md) or the disk is almost full, the helper is ended and not even asked for the displays. The recording goes on by itself afterwards. The session and the yes belong to what the triggers count, so a ticket from before is worth nothing.

## What is left out

- **The address of a web page.** macOS gives it only through Accessibility or through Apple Events to each browser, and both need a permission of their own.
- **Sound.** A meeting is recorded by its own button.
- **Text and its places.** Core stores no positions. If that is ever added, they have to be made from the text after `removeSecrets`.
- **The HEVC movies of Reprise.** Old pictures are not put into movies (#16). The pictures themselves are HEIC at 0.85, as Reprise keeps them (JPEG when macOS cannot encode HEIC).
- **The storage of captures** is still in One DB for now (#957).

## What only a real Mac can show

The tests use made-up windows, made-up pixels and a stand-in for the helper that speaks the same wire over real pipes. CI builds the Swift and Objective-C parts and runs their tests without a permission. Not shown by any of them: the question of macOS with the name of Solum, a permission that counts without a restart, the locked screen, secure input in real apps, how long Vision takes on a real screen, the excluded windows cut out by ScreenCaptureKit itself, two displays and the display chosen after scrolling, the menu bar rows of a real display, that a banner is kept out, five minutes of idleness, and that macOS asks again after a new build. An earlier try of Vision in a separate process hung in Apple's own compiler for the Neural Engine; solumd ends such a helper after two minutes and tries again.
