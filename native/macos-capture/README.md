# Solum's helper for the screen on a Mac

A SwiftPM package with no dependencies, for macOS 14 and later. `solum-native-capture` is in every build of the Mac app and is started by solumd. What it is for, who asks it and what is stored is in [Recording the screen on a Mac](../../docs/native-capture-ingest.md).

- `NativeCaptureParentIdentity` looks at the place of the helper and at who started it. Anything else than solumd of the same app ends it with 3, before it has asked macOS for anything. With a team at build time it also checks the signatures.
- `NativeCaptureProtocol` is the wire (`--owned-capture-v3`, JSON lines on stdin and stdout). It ends with the pipe.
- `NativeOwnedCapture` puts the checks around one picture in their order. `MacWindowCaptureSource` finds the window in front in the list of CoreGraphics and takes its pixels with ScreenCaptureKit (`desktopIndependentWindow`, no cursor, no sound). It never takes another window instead.
- `MeetingProtocol` is the other role of the same file (`--meeting-v1`), see [Meetings by themselves](../../docs/meeting-automation.md#calls-on-a-mac-13). `MicrophoneUse` asks Core Audio which of the named programs have the microphone open (macOS 14.2 or later, no permission), and gives the names that macOS shows for them. `CallSound` gives the sound of one program through ScreenCaptureKit, as 16 kHz mono, with no picture. It ends by itself when the screen is locked or the permission is gone.
- `NativeSecureFieldProbe` tells whether a password field is active. `CapturePicture` makes the JPEG.
- `ScreenOCRSession` and `ScreenTextReader` read the text: Vision on the Mac, signatures of tiles with 32 pixels, moved lines after scrolling, and only what has changed is read again. They hold the tiles and the text of one frame. Another window, other rules, a refusal or an error clears them.

## Verification

```sh
swift test --package-path native/macos-capture
```

The tests draw their pictures in memory and use a made-up source, so they need no permission and look at no screen. `Tests/NativeCaptureFixture` speaks the real wire with made-up content for `SOLUM_SYNTHETIC_SWIFT_FIXTURE` in the tests of solumd. It is in no build of the app.

## Attribution

The tile geometry and Vision recognizer, language hints and adapted synthetic fixtures originate from the user's [Reprise source](https://github.com/hyungchulc/reprise/tree/ac7fc332b4d579930fe757f8b393285ab9345fb6), by the same author. In Solum they are covered by the Solum License in the repository root.
