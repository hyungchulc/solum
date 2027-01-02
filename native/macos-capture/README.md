# Solum's helper for the screen on a Mac

A SwiftPM package with no dependencies, for macOS 14 and later. Its one program, `solum-native-capture`, is in every build of the Mac app twice, as `solum-native-screen` and as `solum-native-meeting`, and is started by solumd. Each file does only its own job, because macOS takes [two processes of one file](../../docs/native-capture-ingest.md#who-does-what) for the same program. What it is for, who asks it and what is stored is in [Recording the screen on a Mac](../../docs/native-capture-ingest.md).

- `NativeCaptureParentIdentity` looks at the place of the helper and at who started it. Anything else than solumd of the same app ends it with 3, before it has asked macOS for anything. With a team at build time it also checks the signatures.
- `NativeCaptureProtocol` is the wire (`--owned-capture-v3`, JSON lines on stdin and stdout). It takes the next request while the text of the last picture is still read, and ends with the pipe.
- `NativeOwnedCapture` puts the checks around one picture in their order: the picture goes as `frame` right after the pixels and before the text is read, and the terminal `sample` carries only the text; an unchanged screen sends neither. `DisplayChooser` picks the display in use and the apps that remain in the picture (`visibleApps`, `visibleWindowTitles`), without touching a window, permission or clock. For a picture that somebody asked for with a key, to draw on it and ask (`CapturePurpose.question`, #954), it picks the display that was named, and Solum's own ordinary windows stay in. `MacDisplayCaptureSource` reads that list from CoreGraphics and takes the whole display with ScreenCaptureKit (`SCContentFilter(display:excludingApplications:exceptingWindows:)`, no cursor, no sound): Solum, Notification Center and the excluded apps are cut out, a window with an excluded title anywhere on the display or an excluded app in front stops it, and the menu bar is left off the picture and the text unless a full-screen window covers it. With several displays the one with the focused window is taken, or the one where somebody scrolled or clicked since the last key. After five minutes without input nothing is taken.
- `MeetingProtocol` is the job of `solum-native-meeting` (`--meeting-v1`), see [Meetings by themselves](../../docs/meeting-automation.md#calls-on-a-mac-13). `MicrophoneUse` asks Core Audio which of the named programs have the microphone open (macOS 14.2 or later, no permission), and gives the names that macOS shows for them. `CallSound` gives the sound of one program through ScreenCaptureKit, as 16 kHz mono, with no picture. It ends by itself when the screen is locked or the permission is gone.
- `NativeSecureFieldProbe` tells whether a password field is active. `CapturePicture` cuts off the menu bar rows and makes a picture of every pixel of the display that fits one line of the pipe (at most 4 MB), lowering the quality before the size: HEIC at 0.85 for a stored capture, as Reprise stores one (#955), with a JPEG when macOS cannot encode HEIC, and always as JPEG for a question, which is never stored.
- `ScreenOCRSession` and `ScreenTextReader` read the text: Vision on the Mac, signatures of tiles with 32 pixels, moved lines after scrolling, and only what has changed is read again. They hold the tiles and the text of one frame. Another window, other rules, a refusal or an error clears them.

## Verification

```sh
swift test --package-path native/macos-capture
```

The tests draw their pictures in memory and use a made-up source, so they need no permission and look at no screen. `Tests/NativeCaptureFixture` speaks the real wire with made-up content for `SOLUM_SYNTHETIC_SWIFT_FIXTURE` in the tests of solumd. It is in no build of the app.

## Attribution

The tile geometry and Vision recognizer, language hints and adapted synthetic fixtures originate from the user's [Reprise source](https://github.com/hyungchulc/reprise/tree/ac7fc332b4d579930fe757f8b393285ab9345fb6), by the same author; `DisplayChooser` and the display capture follow its `CaptureEngine.swift` of the same tree. In Solum they are covered by the Solum License in the repository root.
