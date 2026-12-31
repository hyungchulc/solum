# Solum on the phone

Research for [#158](https://github.com/hyungchulc/solum/issues/158), checked against the code at `7648feb8`. Every link was read on 2026-12-29, some from a copy that is a little older, see [Sources](#sources-and-their-age).

A statement with a link or a file is a fact from there. **(I)** marks an inference. So are all cells of the [comparison](#comparison) without a link, and all estimates of effort. When this was written, no app had been built. What came of the first one is under [What the first test said](#what-the-first-test-said).

## Recommendation

Build **one app with React Native and Expo**, with the widgets in SwiftUI and Jetpack Compose through Expo's own package, and small pieces of Swift or Kotlin where Expo has nothing.

Why (I):

- The wish that decides most is the widget that an agent makes. Expo draws widgets on iOS and Android with one package. Every other way needs that work twice, or a package from the community.
- The issue wants iOS and Android. One maker cannot keep two native apps and the desktop app at the same pace.
- What can be shared is the part of our code that has no screen in it: types, texts, the rules of quick capture. TypeScript keeps it.
- The phone needs screens of its own anyway. Those of the desktop are built for a wide window.

**When to change the mind:** if the [first test](#what-to-try-first) fails on widgets or on the share sheet, or if the owner wants the iPhone only, write it in Swift.

The way between phone and computer is the same for every choice, so it comes first: pairing, a list of devices and a small set of routes. That part needs no app.

## What the app has to do

From the issue and its comments of 2026-12-29:

| Need | What it means for the choice |
| --- | --- |
| Quick capture by text, voice, photo and share sheet | A share extension on iOS, the microphone, a queue |
| Chat, records, calendar, tasks | Long lists, Markdown, a keyboard that behaves |
| Notifications without the content at the push provider | The app must decrypt a notification before it is shown |
| Widgets that an agent makes, with buttons | Fixed parts in the app, a description as data, on both systems |
| Works for a while without the computer | A queue on the phone, and routes that take the same thing twice without harm |
| Korean and English, from the shared texts | The catalogs are plain TypeScript objects |
| No web app, no server of Solum's | [Decided](https://github.com/hyungchulc/solum/issues/157) by the owner |

## What there is to share today

| Part | Size or place | On a phone |
| --- | --- | --- |
| Screens in `apps/desktop/src/components` | About 9,300 lines of TSX with Tailwind classes, `lucide-react` and `recharts` | Only inside a web view. React Native has no DOM |
| `apps/desktop/src/api.ts` | The types and calls of solumd | The types. The calls have all rights of the user, which a phone should not have |
| `apps/desktop/src/i18n` | About 3,200 lines for each language | The catalogs |
| `packages/core/src/capture/quickCapture.ts` and others without Node | The desktop app uses them already | As they are |
| The rest of `@solum/core` | Needs `node:sqlite` | No. The phone asks solumd |

So "reuse of the React UI" means two different things (I). Tauri would show today's screens, which then need a layout for 390 pixels and touch. React Native would share language, types, texts and logic, and none of the screens.

## Comparison

| | Tauri v2 mobile | React Native with Expo | Swift and Kotlin | PWA |
| --- | --- | --- | --- | --- |
| Reuse of our UI | Most: the same screens in a web view, plus a phone layout | Types, texts, logic. Web parts can be [embedded](https://docs.expo.dev/guides/dom-components.md) | Texts, through a converter | All |
| Push | No [official plugin](https://github.com/tauri-apps/plugins-workspace) for remote push | Part of Expo, through its [free service](https://docs.expo.dev/push-notifications/faq.md) or directly | All that the system can do | [Only when installed](https://firt.dev/notes/pwa-ios/) on the home screen |
| Decrypting a push | A Swift extension, by hand | A Swift extension, added when the project is generated | Built for it | In the service worker |
| Background work | By hand | [`expo-background-task`](https://docs.expo.dev/versions/latest/sdk/background-task.md), at least 15 minutes apart, on iOS often far later | The same limits, more ways to use them | [No background sync](https://firt.dev/notes/pwa-ios/) on iOS |
| Share sheet, into Solum | [A community plugin](https://docs.rs/crate/tauri-plugin-mobile-sharetarget/latest), with an extension set up in Xcode | [`expo-sharing`](https://docs.expo.dev/versions/latest/sdk/sharing.md), marked experimental | Built for it | [Not on iOS](https://firt.dev/notes/pwa-ios/) |
| Voice | By hand | [A community module](https://github.com/jamsch/expo-speech-recognition), on the device from iOS 17 and Android 13 | The newest: [`SpeechTranscriber`](https://developer.apple.com/documentation/speech/speechtranscriber.md) from iOS 26 | Depends on the browser |
| Widgets by an agent | [A community plugin](https://docs.rs/crate/tauri-plugin-widgets/0.4.3/source/docs/guide/setup/ios.md) that draws from a description, version 0.4 | [`expo-widgets`](https://docs.expo.dev/versions/latest/sdk/widgets.md) by the makers of Expo, iOS and Android | Best, written twice | None |
| Store review | Risk: close to "a repackaged website" | Ordinary | Ordinary | No store |
| Queue without a connection | Rust or web storage | SQLite or files | The storage of the system | Storage that the browser can clear |
| Scanning a QR code | [Official plugin](https://github.com/tauri-apps/plugins-workspace) | Part of Expo | Built in | Camera in the browser |
| Languages to know | Rust, TypeScript, Swift, Kotlin | TypeScript, a little Swift and Kotlin | Swift, Kotlin | TypeScript |
| Effort for one maker | Small at first, large at the edges | Medium | Large, twice | Small |

The PWA is only here to compare. The owner has decided against a web app, and on an iPhone it could do neither widgets nor the share sheet.

### Tauri v2 mobile

- For: the desktop app is Tauri already, and a first screen on a phone would be there soonest (I).
- Against: the screens are the easy part of this app. The hard parts live outside the web view: widgets, share extension, encrypted push, background work. There Tauri gives a project in Xcode and leaves the rest to us (I).
- With 2.0, its makers wrote that they were ["not completely happy about the developer experience"](https://v2.tauri.app/blog/tauri-20/) on mobile, and that not all official plugins work there. That was in October 2024.
- The packages for widgets and for the share sheet are from the community. If one is given up, it is ours to carry.

### React Native with Expo

- Widgets are written in TypeScript. On iOS they become SwiftUI, with a small runtime of their own in the widget extension. On Android they become Jetpack Compose, which has to be switched on and has [fewer parts](https://docs.expo.dev/versions/latest/sdk/widgets.md). The parts come from two sets, so a widget for both needs a thin layer of ours (I). Timelines and widgets with a configuration are for iOS only.
- A button in a widget works while the app is closed, on iOS 17 and later. The page does not say what Android does.
- It works in a pnpm monorepo [since SDK 54](https://docs.expo.dev/guides/monorepos.md), and [can be built](https://docs.expo.dev/guides/local-app-overview/) with Xcode and Android Studio on the owner's own computer.
- Against: frequent new versions to follow, a share extension that Expo calls experimental and ["not officially supported by Apple"](https://docs.expo.dev/versions/latest/sdk/sharing.md), and a second set of screens to keep.
- Web parts can be shown inside the app. Expo recommends that for moving over and for [pages that are opened rarely](https://docs.expo.dev/guides/dom-components.md), not for the whole app.

### Swift and Kotlin with a shared protocol

- The best widgets, the fastest start, the newest speech recognition, and nobody between us and the system.
- Two apps in two languages next to a desktop app in a third. Every feature is made and tested twice (I). For the iPhone alone this argument is gone, and Swift becomes the strongest choice.
- The protocol would need a description that both sides are checked against. With TypeScript on both ends the types do that.

## The questions one by one

### Push without a server of Solum's

This is the hardest one, and no framework solves it.

- Apple takes a push only with a token that a key of the developer has signed, and that key ["must remain private"](https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns.md). So it cannot be inside solumd on everybody's computer.
- **Somebody has to stand in between.** Home Assistant, the closest comparison, sends through [Google's service](https://companion.home-assistant.io/docs/notifications/notification-details), and says that the content is not encrypted there.
- Expo's service takes a push for a phone from anyone who has its [push token](https://docs.expo.dev/push-notifications/sending-notifications.md), at [no cost](https://docs.expo.dev/push-notifications/faq.md) and without a promise that it is up. So solumd could send by itself, without a server of Solum's (I). The developer's key would then lie with Expo.
- The content can stay ours. solumd encrypts it for this one phone, and an extension of the app decrypts it before it is shown. [Apple describes this use](https://developer.apple.com/tutorials/data/documentation/usernotifications/modifying-content-in-newly-delivered-notifications.md). Expo, Apple and Google then see that something came, when, and how long it is (I).
- Without anybody in between there is a [connection to the server itself](https://companion.home-assistant.io/docs/notifications/notification-local), as Home Assistant has it: on iOS only in the home network, on Android with a notification that stays.
- What the phone knows already, such as a reminder with a time, it can show by itself (I). That needs no push and covers a good part.

**Proposal (I):** notifications of the phone itself first. Then Expo's service with encrypted content, switched on by the user, with a line that says who sees what.

### Background work

- iOS decides when. Short intervals are [often ignored](https://docs.expo.dev/versions/latest/sdk/background-task.md), and nothing runs after the user has swiped the app away. That is the system and not Expo.
- So nothing may depend on it. The queue is sent when something is captured and when the app opens, and in the background as an extra (I).

### Reach

- solumd listens on `127.0.0.1` only. [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve.md) leads an https address there that only the person's own network reaches.
- [Funnel](https://tailscale.com/docs/features/tailscale-funnel.md), which is public, can use only the ports 443, 8443 and 10000. On another port, the address for the phone cannot become public through it by mistake (I).
- **The price:** iOS and Android allow [one VPN at a time](https://tailscale.com/docs/reference/faq/other-vpns.md). Whoever has one from work must switch. That will be the first complaint (I).
- In the home network without Tailscale, a phone trusts no certificate of solumd by itself. The code for pairing could carry the fingerprint of one, and the app would accept only that (I). It needs a listener on the network, so it is a step of its own, later and off by default. **Built in [#774](https://github.com/hyungchulc/solum/issues/774):** [devices.md](../devices.md#in-the-network-at-home).
- No relay of Solum's, as decided. It would solve the VPN question and bring a server, costs and one more party to trust.

### Widgets that an agent makes

- iOS draws a widget outside the app, from SwiftUI parts that are in the app. So the agent writes a **description**, never code that is compiled.
- Two forms are possible: a layout as JSON with a query, or a small script. **JSON is the better one (I).** Apple's rule [2.5.2](https://developer.apple.com/app-store/review/guidelines/) lets an app not "download, install, or execute code which introduces or changes features", and [Google](https://support.google.com/googleplay/android-developer/answer/16559646?hl=en) has rules for JavaScript that comes later. JSON is data. It can be checked before it is saved, and shown on the computer in the same way.
- The widget reads from a store on the phone, which the app fills. One that is looked at often gets [about 40 to 70 refreshes a day](https://developer.apple.com/documentation/widgetkit/keeping-a-widget-up-to-date.md). A tap on its button does not count. On Android it is [every 30 minutes, or 15 with WorkManager](https://developer.android.com/develop/ui/compose/glance/glance-app-widget).
- [Pushes for widgets](https://developer.apple.com/documentation/widgetkit/updating-widgets-with-widgetkit-push-notifications.md) only say that something changed, and have a budget too. Whether Expo's service can send them is not known here.
- A widget can show on the lock screen what it holds. So each one needs a setting for that, and the rights of its phone decide what it may ask (I).

### Voice

- The keyboards of both systems have dictation, which works in every text field with nothing built (I). That is enough for the first version.
- Later: record on the phone, and let the computer write the text. Then the sound goes only to the person's own computer. Solum has no engine for that yet.

### Store review

| Rule | Risk (I) | What helps (I) |
| --- | --- | --- |
| [Apple 4.2](https://developer.apple.com/app-store/review/guidelines/): more than "a repackaged website" | High for a web view of the desktop, low otherwise | A native app with capture, share sheet and widgets |
| Apple 4.2.7: a remote desktop app that mirrors one program must stay in the local network | A reviewer could see Solum like this | It mirrors no screen. It keeps things on the phone, and capture works without the computer. Say so in the notes |
| Apple 2.1: the reviewer must be able to use all of it | High: they have no solumd | A demo mode with made-up data, for which Apple wants to be asked first. The rules also name a sample QR code |
| Apple 5.1.2: ask before personal data goes to an AI of someone else | The model is started by the computer, but the question comes from the phone | Say in the app which model answers, before the first message |
| [Google](https://support.google.com/googleplay/android-developer/answer/14151465): 12 testers for 14 days, for a new personal account | Two weeks at least | Start that test early, or use the account of a company |

### Queue without a connection

- Everything that the phone writes gets a key when it is written. Sent twice, it is there once. solumd has to keep that promise, so it belongs to the first routes.
- The phone deletes an entry of its queue only after an answer that says it is saved.
- Reading: the last state with its time, never as if it were fresh.

### Effort

Rough, for one maker with agents that help, until one can use it every day (I):

| | First version: pair, capture, today, one widget | With chat, records, push, both stores |
| --- | --- | --- |
| Tauri | 2 to 3 weeks, longer for the widget | 2 to 4 months |
| Expo | 2 to 4 weeks | 2 to 3 months |
| Swift, iPhone only | 3 to 5 weeks | 3 to 4 months |
| Swift and Kotlin | 6 to 9 weeks | 5 to 7 months |

## What to try first

One week, one iPhone and one Android phone, thrown away afterwards. Each point ends with a yes or a no:

1. An app with Expo in this monorepo, built on the owner's Mac without a paid service, that imports `quickCapture.ts` and a text catalog.
2. It takes the code of a real solumd, waits for the yes, and writes a note over Tailscale. In flight mode the note waits, and afterwards it is there once.
3. **One JSON description**, with a list and a check box, drawn as a widget on both phones. The check box works while the app is closed.
4. A page from Safari and one from Chrome, shared into Solum.
5. An encrypted notification that can be read on the phone, and not at Expo.

If 3 or 4 fails on iOS, the same week in Swift. If only Android fails, start with iOS and keep Expo.

## What the first test said

Tried on 2026-12-31 with [the first app](../../apps/mobile/README.md), Expo SDK 58, on an iOS 26.2 simulator and an Android 15 emulator, each with the real solumd on the same machine. Not on a phone in the hand, and not over Tailscale: the https address had a certificate of its own.

| Point | iPhone | Android |
| --- | --- | --- |
| 1. The app in this repository, with `quickCapture.ts` and the texts | Yes | Yes |
| 2. Pairing, a note, and a note without a connection | Yes | Yes |
| 3. A widget from a description | Not tried yet, [#768](https://github.com/hyungchulc/solum/issues/768) | Not tried yet |
| 4. A page shared into Solum | Not seen yet. The app shows up as built, and Safari of the simulator did not open its menu for the test | Yes, with its title |
| 5. An encrypted notification | Not tried yet, [#772](https://github.com/hyungchulc/solum/issues/772) | Not tried yet |

What it taught:

- **`expo-sharing` leaves out the title** of a shared page on both systems. A small patch adds it. On Android the package comes built already, so a patch does nothing until it is built from its source.
- **A page that can be pulled is another page** for React Native than one that cannot. So the page began anew at the moment of the pairing, and a half written note was gone. Now it can always be pulled, and what is half written is on the disk.
- **The engine has no `Intl.Locale`,** so the app was in English on a Korean phone.
- **The packages need their own lockfile** and the layout of npm (`nodeLinker: hoisted`), or the desktop app and solumd install all of React Native.
- **On Android 15 the keyboard lies over the page.** The system does not make the window smaller any more.
- **A free Apple Account** puts the app on one's own iPhone from a Mac with Xcode, [for 7 days at a time](https://developer.apple.com/support/compare-memberships/). Whether it also allows the storage that the share extension needs has not been tried.

## The order after that

1. Pairing and devices in solumd, with two rights: write a note, see what is due. Off by default.
2. The app with exactly these two, the queue and the share sheet, for the owner alone.
3. The widget from a description: first a fixed one, then by an agent.
4. Chat, as a right of its own, then records and calendar.
5. Push, after the decision below. Then the stores.

## Decisions for the owner

1. **iPhone and Android at once, or the iPhone first?** The recommendation holds for both. For the iPhone alone and for good, Swift would be better. **Decided on 2026-12-31: both, with Expo.**
2. **Push through Expo's service** with encrypted content, or only notifications of the phone itself for now? The alternative is a small sender of Solum's, which is a server after all. **Decided on 2026-12-31: yes, through Expo and encrypted, see [#772](https://github.com/hyungchulc/solum/issues/772).** Reminders of the phone itself come first.
3. **Is Tailscale enough as the only way in at the start?** It takes the place of another VPN. The home network without it would be the next step.
4. **Accounts** at Apple and Google, needed for push and the stores. In whose name?
5. **May a paired phone chat with the models of the computer**, or does that need a yes of its own? Proposed: of its own, because it can start work and cost money. **Decided on 2026-12-31: yes, with a right of its own.** See [devices.md](../devices.md#the-chat).

## Not looked at

Tablets, watches, Flutter and Kotlin Multiplatform. How well each choice works with VoiceOver and TalkBack. What the stores say to Solum's licence.

## Sources and their age

Read on 2026-12-29. Where the reading was of a stored copy, its date is given.

| Source | Date |
| --- | --- |
| Tauri: [plugins and platforms](https://github.com/tauri-apps/plugins-workspace), its README | Copy of 2026-11-19 |
| Tauri: [2.0](https://v2.tauri.app/blog/tauri-20/) | 2024-10-02 |
| Community plugins for Tauri: [widgets 0.4.3](https://docs.rs/crate/tauri-plugin-widgets/0.4.3/source/docs/guide/setup/ios.md), [share target 2.0.0](https://docs.rs/crate/tauri-plugin-mobile-sharetarget/latest) | The second is of 2025-12-24 |
| Expo: [widgets](https://docs.expo.dev/versions/latest/sdk/widgets.md), [sharing](https://docs.expo.dev/versions/latest/sdk/sharing.md), [background task](https://docs.expo.dev/versions/latest/sdk/background-task.md) | SDK 58, copies of 2026-12-28 and 29 |
| Expo: [sending a push](https://docs.expo.dev/push-notifications/sending-notifications.md), [push FAQ](https://docs.expo.dev/push-notifications/faq.md) | Copies of 2026-12-29 |
| Expo: [DOM components](https://docs.expo.dev/guides/dom-components.md), [monorepos](https://docs.expo.dev/guides/monorepos.md), [local builds](https://docs.expo.dev/guides/local-app-overview/) | The first is a copy of 2026-12-27 |
| [expo-speech-recognition](https://github.com/jamsch/expo-speech-recognition) | Copy of 2026-11-21 |
| Apple: [review guidelines](https://developer.apple.com/app-store/review/guidelines/) | Copy of 2026-12-29. The page has no date |
| Apple: [keeping a widget up to date](https://developer.apple.com/documentation/widgetkit/keeping-a-widget-up-to-date.md), [pushes for widgets](https://developer.apple.com/documentation/widgetkit/updating-widgets-with-widgetkit-push-notifications.md) | Copies of 2026-12-27 and 25 |
| Apple: [changing a notification](https://developer.apple.com/tutorials/data/documentation/usernotifications/modifying-content-in-newly-delivered-notifications.md), [tokens for push](https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns.md), [SpeechTranscriber](https://developer.apple.com/documentation/speech/speechtranscriber.md) | Copies of 2026-12-16, 28 and 23 |
| Google: [Glance](https://developer.android.com/develop/ui/compose/glance/glance-app-widget), [testers](https://support.google.com/googleplay/android-developer/answer/14151465), [code that comes later](https://support.google.com/googleplay/android-developer/answer/16559646?hl=en) | Copies of 2026-12-25, 29 and 19 |
| Tailscale: [Serve](https://tailscale.com/docs/features/tailscale-serve.md), [Funnel](https://tailscale.com/docs/features/tailscale-funnel.md), [other VPNs](https://tailscale.com/docs/reference/faq/other-vpns.md) | The first two were checked by Tailscale on 2026-01-20 |
| Home Assistant: [notifications](https://companion.home-assistant.io/docs/notifications/notification-details), [local push](https://companion.home-assistant.io/docs/notifications/notification-local) | Copies of 2026-12-28 |
| [PWAs on iOS](https://firt.dev/notes/pwa-ios/), by Maximiliano Firtman | 2026-10-13 |
