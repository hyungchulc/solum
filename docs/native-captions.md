# Captions over other apps (part of #14 and #15)

The live captions and the answers of the meeting assistant are a part of the main window. Two switches of this device in
**Settings → General → Shortcuts**, both off by default, bring them to other apps:

- **Captions over other apps on this device**: while the captions are open and Solum is not in front, they show in one small
  window above the other apps, and the captions shortcut works in every app.
- **Global answer shortcut on this device**: the answer shortcut works in every app too. It needs the first switch, because
  that window shows the answer.

The keys are those of the settings, so a shortcut that another action of Solum has is refused there. When the system or
another app has the keys, the switch says so, and the shortcut still works in Solum.

## What the window does

- It shows the lines, their translation and the newest answer with the size, color, background and number of lines of the
  settings. It always says whether somebody listens, and has a **Stop listening** for as long as that is so.
- It can be dragged by its handle. The place is kept for this device, as a part of the room on that screen, so the window
  stays inside of it when it grows. Before the first move it stands where the captions are in the app.
- It comes up without taking the keys from the app in front. A click in it is a click in Solum.
- **Close** closes the captions, which ends the listening, like the same button in Solum. The window hides when Solum comes
  to the front, when another workspace opens, when Solum is incognito and when the captions close. In incognito, both
  shortcuts are given back to the system too.
- Its background is solid. The part of the background setting is mixed with the color of the window, not with the app below.
- It is protected from screen capture like the timeline, so what was said gets into no picture of the screen.

## Microphone

There is one engine, in the page of the main window. It goes on while that window is behind others, or closed to the menu bar
or tray. The small window has no microphone of its own, and neither do the shortcuts: they show or hide the captions, or ask
for an answer to what was heard already. **Listen** in the small window asks what the button in Solum asks, again for every
start when the sound may leave this computer, and the main page looks at that once more. The first start is always in Solum,
because the packaged Mac app lets only its focused main window ask for the microphone.

In the Mac app the helper of the Mac recognizes the speech where it can. The speech recognition of WebKit, which is used where it cannot, can end while its page is covered or hidden. Then the window says that nobody listens, and
to keep a part of Solum on the screen. This has to be tried on a Mac.

## How it is made

`native_captions.rs` owns the window `captions-overlay`. The main page sends what to draw (`update_captions_overlay`), and the
window sends back its height, a drag, and which of its buttons was pressed. Both commands look at the label and the address of
the page that calls. The capability `captions.json` lets the window listen to events and nothing else, and it is not among the
windows that may send a request to `solumd`. When it is hidden, what it showed is taken away. Only its place is stored, in the
local storage of the app.

## What is missing

- Sound of the system, such as the other side of a call.
- Leaving out what was said while an excluded app was in front, outside of the Mac app. There it is
  [done](meeting-automation.md#the-captions-of-the-mac-app-492). Excluded words hold for every line everywhere.

## To try on a Mac

1. Both switches off: the shortcuts do nothing in another app, and no window comes up.
2. Switch on, start listening in Solum, go to another app: the window comes up and typing still goes to that app. The same on
   another Space and above a full-screen app, and with the window of Solum covered, minimized, closed and hidden with `Cmd+H`.
3. Stop, Answer, Close and dragging with the first click. The place after a restart, and with a second screen that is gone.
4. Go incognito and open another workspace while the window is up.
