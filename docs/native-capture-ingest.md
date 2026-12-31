# Recording the screen on a Mac

Part of #11. Solum records the window in front: a picture, and the text that macOS's own recognition reads in it, on the Mac. This page says how the parts work together, what each of them checks, and what is not proved. The words for users are in Settings → Privacy & Security → Capture of the screen.

## Who does what

1. **The app** (`managed_daemon.rs`) finds the helper at its fixed place in its own bundle, `Contents/Resources/capture/bin/solum-native-capture`, and gives solumd the path in `SOLUM_CAPTURE_HELPER`, as it does with the helper for speech. It has no other part in a recording.
2. **solumd** (`nativeCaptureRuntime.ts`, `nativeCaptureOwner.ts`) decides when a picture is taken, starts the helper itself over two anonymous pipes, and is the only one that stores. Without the path, such as in a browser or on another system, `GET /api/capture` says `supported: false`, and there is no switch.
3. **The helper** ([`native/macos-capture`](../native/macos-capture/README.md)) looks which window is in front, asks macOS for its pixels and reads the text. It keeps nothing, writes no file and ends with its pipe.

There is no socket, port, key or file that leads to the helper or to the writer. Another program that solumd starts gets neither pipe. A test on Linux compares what such a program has open with what solumd has open.

## The yes of the user

- `PATCH /api/capture` with `{ on: true }` is the only way to a yes (`packages/core/src/capture/captureConsent.ts`). It needs the header that no other website can send. The setting `connections.repriseCaptureEnabled` alone, from a restore, an older version or the settings route, is none.
- The yes (`capture.consent`) names the workspace, the folder as the disk knows it, and the time. In a restored workspace, on another computer or in a copy of the folder it does not count. Restore deletes it, and export and sync leave it out.
- Switching the setting off by any way ends the yes in the same step, with triggers in the database.
- A pause is part of the yes, so it stays over a restart. Without a pause, a recording goes on by itself when Solum starts again.

## One picture

1. `prepare`: solumd sends the rules of this moment. The helper asks macOS for the permission without a question to the user, and answers with the app, the title and the window in front, or with nothing. Nothing is there while the screen is locked or asleep, for a window without a title, for an app of the menu bar only, and for Solum itself.
2. `NativeCaptureWriter.begin` checks the yes, incognito, the room on the disk, the password field and the exclusions, and gives a ticket for exactly this window.
3. `capture`: the helper checks the window, the rules, the permission and the password field once more and sends `revalidate`. Only after the `grant` of solumd it asks macOS for the pixels.
4. It checks the same things after the pixels and after the recognition. If something is different, nothing is sent. The title may change on the way, such as with a spinner, as long as the rules allow the new one. A window without a changed pixel is only said to be `unchanged`.
5. `NativeCaptureWriter.commit` takes the ticket once. It checks everything again, now also the words in the text, and takes out keys and passwords. The picture is written only after a first full check. The record and the entry of its picture are made in one transaction in which all is checked a last time; otherwise the file is removed. Triggers count each change of a rule, so a rule that was changed and changed back in between ends the ticket too.

The wire is one JSON object on a line, with at most 1 MB to the helper and 12 MB from it. The helper ends at a request that it does not know, and solumd ends the helper at an answer that is late, too long or not expected.

What is stored is a `capture` record (`source: solum-native-screen`, provenance `ocr`) with app, title, text and time, and a JPEG with at most 1920 pixels on its longest side and at most 4 MB. It is an ordinary capture from then on: the Timeline, the search, bookmarks, exclusions, the days to keep, smaller old pictures, the storage view, deletion and backups treat it like one of an import. No memory page is made of it.

The pause between two pictures is `connections.captureIntervalSec` (10 seconds unless changed). Without the permission, solumd looks again every 15 seconds. After a helper that failed, it waits 15 seconds, then twice as long each time, up to 5 minutes.

## The permission of macOS

- macOS asks for the permission of the app that is responsible for a process. For the helper that is Solum, because the app started solumd and solumd started the helper. **The permission counts for Solum and for every program that Solum starts**: the AI programs, tool servers and plugins too. macOS has no way to give it to the helper alone in this structure. The settings say so beside the permission.
- `POST /api/capture/permission` with `{ ask: true }` lets macOS ask. macOS asks once; after a refusal only the System Settings help. With `{ ask: false }` it only looks. Each look starts a helper of its own, because a running process can keep an old answer.
- Accessibility is not needed.

## Builds without a paid signature

Before the helper looks at anything, it checks its own place (`<app>/Contents/Resources/capture/bin/solum-native-capture`), that its parent is the Node of the same app, and that the parent of that is the program of the same app. If not, it ends with 3. solumd looks before each start that the file is still the one that it found at its own start.

With an ad-hoc signature, that is all there is, and it cannot prove who made the files:

- A changed copy of the whole app would pass the check of the helper. It would not have the permission, because macOS ties the permission to the code of the app that the user allowed.
- For the same reason, **macOS asks again after each new ad-hoc build**. The old entry can still look switched on in the System Settings; switching it off and on again, or removing it, helps.
- A program of the same user that may change files inside the installed app could change solumd or the helper in place. Nothing here stops that, and it is so for every other permission of Solum as well.

With a team (`SOLUM_CAPTURE_SIGNING_TEAM_ID` or, for one Mac, `SOLUM_CAPTURE_LOCAL_DEVELOPMENT_TEAM_ID` at build time), the helper also checks the signatures of itself, of the Node and of the app against that team. It comes on top and replaces no other check. See [the build](daemon-packaging.md#local-headless-macos-bundledmg-no-finder-automation).

## Password fields

- macOS, Safari and the common browsers switch on secure input for a password field, and everybody can ask for that without a permission (`IsSecureEventInputEnabled`). That is what the helper goes by.
- If the user has given Solum the Accessibility permission for something else, the helper also asks for the role of the control in the focus, and reads neither its value nor its name. No answer within 0.15 seconds counts as a password field.
- `privacy.skipSecureFields` (on) leaves the whole capture out then. The helper and the writer both go by it. Only a number is kept (`capture.skippedSecureFields`).
- An app that draws its own field and tells nobody is not noticed. An app that keeps secure input on all the time, such as Terminal with Secure Keyboard Entry, is never captured.

## Incognito and a full disk

While Solum is [incognito](incognito.md) or the disk is almost full, the helper is ended and not even asked for the windows. The recording goes on by itself afterwards. The session and the yes belong to what the triggers count, so a ticket from before is worth nothing.

## What is left out

- **The address of a web page.** macOS gives it only through Accessibility or through Apple Events to each browser, and both need a permission of their own.
- **The whole display**, and other windows beside the one in front.
- **Sound.** A meeting is recorded by its own button.
- **Text and its places.** Core stores no positions. If that is ever added, they have to be made from the text after `removeSecrets`.

## What only a real Mac can show

The tests use made-up windows, made-up pixels and a stand-in for the helper that speaks the same wire over real pipes. CI builds the Swift and Objective-C parts and runs their tests without a permission. Not shown by any of them: the question of macOS with the name of Solum, a permission that counts without a restart, the locked screen, secure input in real apps, how long Vision takes on a real screen, and that macOS asks again after a new build. An earlier try of Vision in a separate process hung in Apple's own compiler for the Neural Engine; solumd ends such a helper after two minutes and tries again.
