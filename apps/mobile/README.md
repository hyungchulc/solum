# Solum on the phone

The first app for iPhone and Android ([#767](https://github.com/hyungchulc/solum/issues/767)), made with React Native and Expo. It is in no store. You build it yourself, and it talks only to `solumd` on your own computer, as [Your phone and other devices](../../docs/devices.md) describes.

## What it does

One page:

- **Connect.** Read the code of **Pair a device** with the camera, or paste it. The phone and the computer show the same number, and you say yes on the computer.
- **Write a note.** `#tags` work as in the quick note of the computer. It is on the phone at once, and goes to the computer when that can be reached. What is half written stays there too when the app is closed.
- **Photos,** when you have allowed that. They come from the picker of the phone, which gives only what you choose, so the app never sees the others. Up to 10 at once go with a note, in parts, and go on after a break. The computer takes out where they were taken, and asks here before it takes one from which it cannot.
- **Spoken notes,** with the same right. The recording goes on while you look at another page of the app and rests while the app is not on the screen, which stays on meanwhile. It can have 30 minutes. The computer keeps the sound and writes down the words where it can ([docs/devices.md](../../docs/devices.md#a-spoken-note)). Closing the app in the middle of a recording loses it.
- **Records,** with a right of their own and only of the kinds and tags that you choose for this phone on the computer. You find them by words, read them with what they are linked to, and see those again without a connection that you have opened: the last 300, and at most five million characters. A list of any length loads as you scroll. **Changing** a record needs one more right. A change waits like a note. When the record was changed on the computer too, the app shows both and you choose, so nothing is overwritten without a word.
- **What waits,** and why. You can change a note as long as it was never sent.
- **What is due** today or overdue, by the day of the phone, with the time at which it was looked up. The list of another day never stands under **Today**.
- **Check a task off,** also without a connection. The phone shows it as done at once and tells the computer when it can. The answer of the computer counts: a task that was moved or deleted there meanwhile stays as it is there, and the app says so.
- **The next two weeks,** when you have allowed that.
- **Reminders,** off at first, under **Settings**. The phone tells you by itself, also without a connection, at the times that Solum has on your computer. It plans the next 60 each time it has reached the computer. So something that you did or moved on the computer can still ring until then, and each reminder says from when it is. A press on **Done** checks the task off. On an iPhone that opens the app.
- **Chat,** when you have allowed that: the one chat of Home. You see who answers before you ask, the answer while it is written, and can stop it. The zone of the phone goes with each question, so "today" and a time without a place are read where the phone is. A question of Solum, such as whether a tool may run, shows all that the computer shows, and you can allow it once or say no. A question that you wrote without a connection waits, and after three hours the app asks you before it sends it. What was said is only in the memory of the app and is asked for anew each time.
- **Share into Solum** from other apps: a page or a text becomes a note with its title and address, after you have looked at it.

The computer is often asleep, or Tailscale is off. That is normal, and the notes wait. They are sent when you write one, when you open the app, and now and then in the background when the system allows it. Nothing depends on the last one.

It speaks the languages of Solum and takes the one of the phone.

## What stays on the phone

- The **token** is where the system keeps passwords, for this one phone only. It is in no backup and does not come along to a new phone, so that two phones are never one device.
- The **notes, photos, questions, changes and check marks that wait** and the **last lists** of what is due are in the storage of the app, which the system encrypts with the phone. The check marks go when you disconnect, and the lists also when the computer does not let the phone in any more. So do the **records** that you have opened, and what is half written about one. The notes, photos, questions and changes of records stay until they are on the computer or you delete them.
- After a move to a new phone, or after pairing anew, a note that was sent without an answer may be on the computer already. The app says so and asks.
- Nothing goes to Expo or to Solum's makers. No text, title or token is written to a log, and a test checks it.

## Build it

You need [Tailscale](https://tailscale.com) or another private https address that leads to your computer, see [Pairing](../../docs/devices.md#pairing). The app does not know [the network at home](../../docs/devices.md#in-the-network-at-home) as a way of its own yet.

```bash
cd apps/mobile
pnpm install
```

**Android,** with Android Studio and a phone in developer mode on the cable:

```bash
pnpm android --variant release
```

Without Android Studio: the workflow **Phone apps** makes an APK on request.

**iPhone,** on a Mac with Xcode and the phone on the cable:

```bash
pnpm exec expo prebuild --platform ios
open ios/Solum.xcworkspace
```

Choose your team under **Signing & Capabilities** for both targets, `Solum` and `expo-sharing-extension`, and give both an identifier of your own when Xcode says that this one is taken. Then run it with the scheme set to **Release**. A free Apple Account is enough to put it on your own phone. [Apple says](https://developer.apple.com/support/compare-memberships/) that such an app has to be built and installed again after 7 days, and that a phone can have 3 of them. Whether a free account also allows the shared storage that **Share into Solum** needs has not been tried. If it does not, take that target out, and all else works.

## For developers

- `src/phone` is everything without a screen. It uses nothing of React Native, so `pnpm test` runs it with the real `solumd` of this repository over HTTP. Install and build the packages at the root first.
- `src/system` is what the phone gives: storage, keychain, language, background, notifications. Reminders are notifications of the phone itself. Nothing is registered at Apple, Google or Expo for them, and the iPhone app asks for no right to get any from outside. On Android they need the right to be exact, `USE_EXACT_ALARM`, for which Google asks a reason in its store. `src/screens` is what one sees.
- The packages have their own lockfile, so that the desktop app and `solumd` install nothing of this. `ios` and `android` are made from `app.json` and are not in the repository.
- **Shared, not copied:** the rules of the quick note (`packages/core/src/capture/quickCapture.ts`) and the texts of the desktop app (`apps/desktop/src/i18n`). `metro.texts.js` leaves out the texts that the app does not show.
- `patches/expo-sharing.patch` adds the title of a shared page, which that package leaves out on both systems. Look at it with each new version. For Android that package comes built already, so `package.json` has it built from its source, or the patch would do nothing.
- **CI** checks the types, runs the tests and makes the code for both phones on every change. The workflow **Phone apps** builds the apps on request.
