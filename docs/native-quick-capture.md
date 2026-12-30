# Native quick capture

The browser and the desktop use the same capture form and workspace-scoped
in-memory drafts. In the desktop app the main window requests registration of
the configured shortcut only after explicit device-local opt-in (off by default), and the native adapter opens or focuses a small
always-on-top webview. A fixed open/hide event carries no note or clipboard
content. Closing the capture window hides it rather than destroying its
webview; closing the main app ends it, so unsaved drafts are not durable
across a full app quit.

## Registration and fallback

- The in-app shortcut works by default. Global registration is an explicit
  device-local setting, separate from workspace backups and agent-editable
  settings. The default Command+Shift+C overlaps Finder’s Open Computer
  shortcut on macOS. Settings warns about conflicts before opt-in. Turning
  global capture off unregisters the effective native binding, without
  changing the in-app shortcut; release failure is surfaced with a quit
  instruction. A fresh install does not create the native hotkey manager.
- The native manager and registrations live on the UI thread. A single
  process-wide dispatcher ignores key releases, repeated presses and
  registrations no longer effective. Timeline and quick capture have separate
  opt-ins, reservations and press generations in that same dispatcher. A
  conflicting registration cannot take over the other action’s key.
- Changes are serialized. The old binding is deactivated before attempting
  to release and replace it. A refusal is reported as an in-app-only
  fallback, not as an effective new global binding. If the OS refused to
  release the old reservation, its events are ignored and release can be
  retried on the next change.
- Settings shows a global binding only after the OS registration result;
  while it is pending or refused the application still has a local key
  handler. If the native window fails to open, the main window can use the
  in-app form. A local fallback draft stays in that form until it is saved
  or explicitly discarded; the native window has its own in-memory draft.
- Under Wayland no app gets a key that another app gets, and the library
  that Solum uses for them knows only X11 there. solumd says so with
  `computer.globalKeys` (`packages/core/src/onboarding/computer.ts`). Without
  it nothing is registered, also not what was switched on before, and
  Settings says it in place of the switch. Outside of a Mac the menu of the
  tray has an entry for the note, which opens the same small window.
- The shortcut opens the form, not a capture of another application's screen
  or text. Copy/paste stays an explicit user action; no clipboard watcher or
  OS screen/input event capture is used.

The capture window and the main app read the local daemon's bootstrap. The
save is scoped to the workspace generation for which the draft was written.
Both webviews bind each action to the key from their own bootstrap. On a
workspace mismatch it is refused, and the original draft stays in memory.
A restore into the same folder gets a new key: the old draft is not placed
in the new capture field unless the user explicitly takes it over.
After saving in the native window, returning focus to the main app refreshes
One DB.

## Verification boundaries

The Rust unit tests exercise registration transitions with fake registrars
and key press/release handling without installing an operating-system
shortcut. The desktop bridge tests exercise serialized registration results
and fixed events. Browser development mode continues to work without native
commands.

A mocked Tauri bridge and a real browser can verify window routing,
hide/reopen, fallback status and persistence against a disposable daemon.
That does **not** prove the operating system delivers a real global
shortcut, that a window appears on top of every other app/Space, or that
macOS, Windows and Linux clipboard permissions are granted. Actual native validation must use a
disposable workspace, an authorized temporary shortcut, no private clipboard
content, and restore the previous binding afterwards:

1. With Solum quit, verify Finder’s Command+Shift+C opens Computer. Launch a
   fresh candidate without changing Settings and verify Finder still opens
   Computer; in-app capture still works. Then opt in and register an otherwise unused shortcut, confirm Settings reports it active,
   and press and hold it from another app. Verify one small window.
2. Type a synthetic note, close/reopen and refocus it, then save. Verify One
   DB has one inbox record. Disable global capture and confirm the old
   native binding is released while the in-app chord still works. Re-enable
   with a distinct test chord, then confirm app exit removes the OS binding.
3. Deliberately select an already claimed temporary shortcut in a controlled
   test; verify the fallback status and that the previous key cannot open
   Solum unexpectedly. Restore the initial shortcut.
4. Repeat with native window creation/registration denied and on supported
   platform/desktop variants.

## Global timeline (partial #12)

The separate, off-by-default device preference in Settings registers the
configured timeline shortcut through the same native owner. With the binding
active, Solum brings its main window forward and toggles the existing
in-app timeline; it does not open a second webview, start recording, or pass
history through an OS event. The local shortcut continues to work if native
registration is unavailable; neither action enables the other. An open
unrelated dialog is not interrupted by the timeline event.

This is not yet a dedicated full-screen window over other apps or Spaces.
Verify physical cross-app key delivery, hold/release, opt-out/rebind and
foreground/Space behavior in a disposable workspace before accepting that
part of #12. Test both bindings together, including conflict and release
refusal, without reading actual capture history. Issue #65 remains open
through independent native verification.
