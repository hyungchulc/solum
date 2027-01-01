# Capture, meetings and speech on Windows and Linux

Research for [#763](https://github.com/hyungchulc/solum/issues/763), checked against the code at `e6be036`. Every link was read on 2026-12-30, many from a stored copy that is a little older, see [Sources](#sources-and-their-age).

A statement with a link or a file is a fact from there. **(I)** marks an inference. So are all estimates of effort. **(T)** marks what was tried for this page, on one computer with Ubuntu 24.04 and no screen, see [What was tried](#what-was-tried). **Nothing was tried on Windows, and nothing on a real Linux desktop.** All that is said about them was only read.

**Changed on the Mac (#955):** the Mac now records the whole display in use, below the menu bar, with excluded apps and Notification Center cut out, as Reprise does ([docs/native-capture-ingest.md](../native-capture-ingest.md)). The comparison below was written for one window. Windows and Linux (#827) follow the same rule and have to look at the display, not only the window; a workspace that moves there needs its pictures in a format that a web view on those systems can show.

## Recommendation

| | Windows 11 | Linux |
| --- | --- | --- |
| **Capture of the screen** | **Yes, if the password test passes.** Windows.Graphics.Capture for the window in front, the recognition of Windows for its text, UI Automation for the password field | **Not on this system, for now.** Under Wayland an app cannot find out which app is in front, and X11 is going away |
| **Meetings** | **Yes.** First the microphone in the window of Solum, then the sound of the one app with the call | **Yes, later.** First the microphone, which needs a small change, then PipeWire |
| **Speech to text** | **Yes: whisper.cpp** | **Yes: the same** |

Why (I):

- **Speech comes first.** One engine serves both systems, it needs no right of the system, and it is also what a transcript of a meeting is made with.
- **Windows gives all that the rules of Solum ask for:** the name and program of the window in front, a picture of that window alone, and a question for the password field that can also be answered with "I do not know".
- **Linux gives a picture but not its context.** Without the app in front, no app can be left out and no password field can be ruled out. A capture that cannot keep these two promises must not be there. Timeline still shows what was imported.
- **On Windows it needs a signed app with a package identity.** That is a certificate and some work on the installer, before the first picture. See [Decisions](#decisions-for-the-owner).

**When to change the mind:** if a password field is ever reported as "no password field" in the [first test](#what-to-try-first), there is no capture on Windows either. If GNOME gets a way to ask for the app in front, look at Linux again.

All three come after an app that starts its own `solumd` there. Today only the Mac app does (`managed_daemon` in `lib.rs`), which belongs to [#156](https://github.com/hyungchulc/solum/issues/156).

## What must not be lost

From `docs/native-capture-ingest.md` and the code:

| Rule | What a system must be able to say |
| --- | --- |
| No picture while a password field is active. "Not known" counts as active | Which control has the focus, and what kind it is |
| Apps can be left out | Name and program of the window in front |
| `NativeCaptureWriter` takes a capture only with a complete list of what is visible, and with the same window before and after | All visible windows with app and title |
| Nothing before the person has said yes | Solum's own question, also where the system asks nothing |
| A recording of a meeting takes the call, and not silently the whole computer (`docs/meeting-automation.md`) | The sound of one app |
| No sound leaves the computer without a yes (`speech.ts`) | An engine that says where it works |

## Windows

### The questions one by one

| Question | Answer | Rights of an administrator | What the person sees | Cost and licence |
| --- | --- | --- | --- | --- |
| Picture of the window in front | [`CreateForWindow`](https://learn.microsoft.com/en-us/windows/win32/api/windows.graphics.capture.interop/nf-windows-graphics-capture-interop-igraphicscaptureiteminterop-createforwindow) takes one window, since Windows 10 1903. The dialog for choosing is [another way](https://learn.microsoft.com/en-us/windows/apps/develop/media-authoring-processing/screen-capture) and not needed (I) | No (I) | A yellow frame, unless the next line is done | No number found. Part of Windows |
| The yellow frame | Goes away after [one yes](https://learn.microsoft.com/en-us/uwp/api/windows.graphics.capture.graphicscapturesession.isborderrequired), from build 20348. The app needs a package with a [capability](https://learn.microsoft.com/en-us/uwp/schemas/appxpackage/uapmanifestschema/element-uap11-capability) for it. After a no it stays | No (I) | One question of Windows. Without it a frame at each picture, so it would flash every ten seconds (I) | |
| Text in a picture | [Windows.Media.Ocr](https://learn.microsoft.com/uwp/api/windows.media.ocr), see [Text in a picture](#text-in-a-picture) | [Not in Settings](https://learn.microsoft.com/windows-hardware/manufacture/desktop/features-on-demand-language-fod) on Windows 11. Yes with [PowerShell](https://learn.microsoft.com/windows/powertoys/text-extractor) | Nothing, or a language to add | No number found. Part of Windows |
| Which app and window | The window in front, its process, and the [path of the program](https://devblogs.microsoft.com/oldnewthing/20131202-00/?p=2503), with the smallest right there is. A change can be [reported](https://devblogs.microsoft.com/oldnewthing/20131202-00/?p=2503), so nobody has to ask in a loop | No (I) | Nothing | Very little (I) |
| Password field | [`IsPassword`](https://learn.microsoft.com/en-us/windows/desktop/api/UIAutomationClient/nf-uiautomationclient-iuiautomationelement-get_currentispassword) of UI Automation, see [below](#when-it-is-not-known-whether-a-password-field-is-active) | No, but windows of an administrator [cannot be asked](https://learn.microsoft.com/windows/win32/winauto/uiauto-securityoverview) | Nothing | A few questions for each picture (I). In a browser they can [turn its accessibility on](https://chromium.googlesource.com/chromium/src/+/HEAD/docs/accessibility/overview.md), which costs, see [Tree and picture](#text-from-the-accessibility-tree-and-from-the-picture) |
| Sound of a meeting | [Loopback](https://learn.microsoft.com/en-us/windows/win32/coreaudio/loopback-recording?redirectedfrom=MSDN) needs no special device. From build 20348 it can take [one program and what it started](https://learn.microsoft.com/en-us/samples/microsoft/windows-classic-samples/applicationloopbackaudio-sample/), or all but that. Protected sound stays out | No (I) | Nothing found that asks. Solum must ask and show it (I) | Little (I). Part of Windows |
| Microphone in the window | WebView2 [shows a question of its own](https://v3.wails.io/features/windows/permissions) when the app does not answer. Solum answers only on a Mac (`lib.rs`). An answer is [kept](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2permissionrequestedeventargs3) | No (I) | That question. A [switch](https://support.microsoft.com/en-US/Windows/privacy/turn-on-app-permissions-for-your-microphone-in-windows) for desktop apps in Settings | |
| Speech to text | See [Speech](#speech-to-text) | No | | |

### Four things that decide the plan

1. **Windows 11 as the lowest version.** The frame and the sound of one app both need build 20348, which no Windows 10 for ordinary computers has (I).
2. **A package identity.** Microsoft supports Windows.Media.Ocr in a desktop app [only with one](https://learn.microsoft.com/uwp/api/windows.media.ocr), and has [said so again](https://learn.microsoft.com/en-us/answers/questions/4354/is-the-ocr-api-supported-from-win32-applications-w) when asked. It may work without, but nobody promises it. The frame needs it too. Tauri builds [MSI and NSIS](https://v2.tauri.app/distribute/windows-installer/), which give none. There are two ways: a small [identity package](https://learn.microsoft.com/en-us/windows/apps/desktop/modernize/grant-identity-to-nonpackaged-apps) next to the installer that exists, or MSIX. Microsoft has a [guide for Tauri](https://learn.microsoft.com/en-us/WINDOWS/APPS/dev-tools/winapp-cli/guides/tauri).
3. **A certificate.** The identity package must be [signed with one that the computer trusts](https://learn.microsoft.com/en-us/windows/apps/desktop/modernize/grant-identity-to-nonpackaged-apps).
4. **New questions of Windows are coming.** Desktop apps will [ask at the first use](https://www.elevenforum.com/t/get-ready-for-per-app-camera-microphone-and-location-controls-in-windows-11.51694/) of the microphone, with a switch for each app. Unsigned apps share one switch. This was in preview builds of October 2026. The text does not mention the screen.

A window of Solum can [stay out of every capture](https://learn.microsoft.com/windows/win32/api/winuser/nf-winuser-setwindowdisplayaffinity), as the timeline does on a Mac.

## Linux

### The questions one by one

| Question | Answer | Rights of an administrator | What the person sees | Cost and licence |
| --- | --- | --- | --- | --- |
| Picture under Wayland | The [portal for screen casts](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.ScreenCast.html) gives the monitor or the window that **the person** picked, as a stream of PipeWire. Not "the one in front" (I) | No (I) | A dialog for choosing, and on GNOME a [sign in the top bar](https://lists.gnome.org/archives/commits-list/2022-August/msg00179.html) | No number found |
| Is the yes kept? | Yes, with `persist_mode` 2, [until it is taken back](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.ScreenCast.html). The token works once and brings a new one. For a monitor that is enough. A window comes back on GNOME only if its [title is still alike](https://lists.gnome.org/archives/commits-list/2022-March/msg06588.html), and on KDE the dialog [comes again](https://bugs.kde.org/show_bug.cgi?id=504931) when the window is gone | No (I) | Nothing the next time | |
| Picture under X11 | Any app can read any window. Tried with a made-up one: title, process and picture, and nobody was asked (T) | No (T) | **Nothing at all** | 4 ms for a window of 1280 × 800, without a graphics card (T) |
| How long there is X11 | GNOME has none [since 50](https://itsfoss.com/news/gnome-50-release/), of March 2026, and Ubuntu [since 25.10](https://discourse.ubuntu.com/t/ubuntu-25-10-drops-support-for-gnome-on-xorg/62538). KDE has none [since Plasma 6.8](https://linuxiac.com/kde-plasma-6-8-released-drops-x11-sessions-after-30-years-of-kde/), of October 2026 | | | |
| Text in a picture | Tesseract or PaddleOCR, see [Text in a picture](#text-in-a-picture) | To install a package | Nothing | Both Apache 2.0 |
| Which app and window | Known [under X11](https://specifications.freedesktop.org/wm-spec/1.3/ar01s03.html). Under Wayland see [the next part](#which-app-is-in-front-under-wayland) | | | |
| Password field | The role [password text](https://docs.gtk.org/atspi2/enum.Role.html) of AT-SPI. A field of GTK 3 has the same role in its own program (T) | No (I) | Nothing | A few questions for each picture (I) |
| Sound of a meeting | PipeWire can record [what goes to the speaker](https://docs.pipewire.org/audio-capture_8c-example.html), by one property of the stream. A plugin for OBS takes the sound of [one app](https://obsproject.com/forum/resources/pipewire-audio-capture.1458/update/4735/), so that works too (I) | No (I) | Nothing found that asks, for an app outside of a sandbox. Solum must ask (I) | Little (I). The licence was not looked up |
| Microphone in the window | See [The microphone](#the-microphone-in-the-window-on-linux) | No | | |
| Speech to text | See [Speech](#speech-to-text) | No | | |

### Which app is in front under Wayland

| Desktop | Can an app know it? |
| --- | --- |
| GNOME | [Not without an extension](https://github.com/2e3s/awatcher) that the person installs. A public way was [proposed](https://gitlab.gnome.org/GNOME/gnome-shell/-/issues/5446), and the page shows no answer |
| KDE | Its own protocol says "[regular clients must not use](https://wayland.app/protocols/kde-plasma-window-management)" it. Its makers [declined](https://bugs.kde.org/show_bug.cgi?id=502647) the protocol of the others and pointed to their own. Trackers use a [script inside of KWin](https://github.com/2e3s/awatcher) |
| Sway, Hyprland | [Yes](https://github.com/2e3s/awatcher) |

AT-SPI also names a focused control and its app. But there "[any application can claim to have the focus at any time](https://blogs.gnome.org/a11y/2024/06)", so it is no proof of what is on the screen.

So on the two large desktops, Solum would have a picture of a whole monitor and no list of what is in it. `NativeCaptureWriter` refuses exactly that, and it should (I). Sway and Hyprland would work, for few people and with code for each (I).

**What could be there instead (I):** one picture at the press of a button, for which the person picks the window in the dialog of the system each time. That is a note, and not a timeline. It was not looked at further.

### The microphone in the window on Linux

There are reports that the web view has none. They are [about WebRTC](https://github.com/tauri-apps/wry/issues/85), the part for calls, and are still true for that. The microphone is another part:

- In WebKitGTK 2.52.6 of Ubuntu 24.04, media streams are **built in and on**. WebRTC is off. The speech recognition of the web view is off too (T).
- Solum's recorder needs the stream and an audio worklet (`recorder.ts`), and no WebRTC.
- WebKitGTK [has no question of its own](https://v3.wails.io/features/windows/permissions). When the app gives no answer, the request is most likely refused. The author of a [guide for Tauri](https://github.com/orgs/tauri-apps/discussions/8426) thinks so too and had not made sure.
- Solum gives an answer only on a Mac (`lib.rs`). **So on Linux "Record" most likely fails today, and a handler with a dialog of Solum's would be the repair (I).** The part of Tauri that Solum uses can do this (`wry` 0.58.2, `src/webkitgtk/mod.rs`).

Whether sound really comes was not tried, because no web view may be started here.

## Text in a picture

### On Windows

- **All nine languages of the app have a package:** `en`, `ko`, `ja`, `zh-Hans`, `zh-Hant`, `es`, `pt-BR`, `fr` and `de` are in a [list of 2021](https://powershellgallery.com/packages/OSD/21.3.9.2/Content/Dictionary/Get-MyWindowsCapability.json) that somebody took from Windows. Microsoft has no list on its pages, only the [command](https://learn.microsoft.com/windows/powertoys/text-extractor) that shows it.
- Only the packages that are installed work. Solum has to say which one is missing and where to add it (I).
- An engine is made for one language. With Korean and English mixed, which is the usual case, the Korean one has to read both (I). To be tried.
- **How good it is in Korean and Japanese: no published measurement was found.**
- The [new recognition](https://learn.microsoft.com/windows/ai/apis/text-recognition) of Windows is "faster and more accurate" by the word of Microsoft, without numbers. It runs [only on a computer with an NPU](https://learn.microsoft.com/windows/ai/apis/), and the pages name no languages. An extra for later.

### On Linux, or as an engine of our own on both

One [measurement in Korean](https://wikidocs.net/441170) with 140 made pictures, on a computer with 4 cores. It is by the author of a book, and is the only one found that says how it was done. The numbers are wrong characters, so less is better:

| | Tesseract 5.3.4 | PaddleOCR, PP-OCRv5 Korean |
| --- | --- | --- |
| Korean document | 2.5 % | 2.5 % |
| Korean and English mixed | 10.2 % | 3.1 % |
| **Small letters, 10 to 12 pixels** | **24.0 %** | **4.3 %** |
| Tables | 10.1 % | 8.0 % |
| All 140 | 20.9 % | 12.4 % |
| Time for one picture, without a graphics card | 1.8 s | 7.9 s, or [5.0 s](https://wikidocs.net/441124) with the small model |
| Size | [Korean 1.7 MB](https://wikidocs.net/441117). As packages of Ubuntu 0.3 MB for the engine, 1.1 for Korean, 1.5 for Japanese (T) | [4.8 MB and 14 MB](https://wikidocs.net/441124) |
| Licence | [Apache 2.0](https://github.com/tesseract-ocr/tesseract/blob/main/README.md) | [Apache 2.0](https://huggingface.co/PaddlePaddle/korean_PP-OCRv5_mobile_rec) |

Both fail alike at two columns, with 76 and 77 %, because of the order of the lines. A screen has columns, so the window should be cut or its lines sorted (I).

**Japanese:** the makers of PaddleOCR give [75.8 %](http://www.paddleocr.ai/main/en/version3.x/algorithm/PP-OCRv5/PP-OCRv5.html) for the small model on one page and [54.7 %](https://paddlepaddle.github.io/PaddleX/3.7/en/module_usage/tutorials/ocr_modules/text_recognition.html) on another, with test pictures of their own. That counts more strictly than the table above: in the Korean model a line is wrong [if one character is](https://huggingface.co/PaddlePaddle/korean_PP-OCRv5_mobile_rec). For Tesseract, a [page](https://book.st-hakky.com/en/purpose/free-ocr-software-comparison-japanese-accuracy-offline) has numbers without saying what was tested, so they are not used here. **So Japanese is open.**

What it means (I): letters on a screen are small, so Tesseract alone is too weak for Korean. PaddleOCR reads them, and at 5 to 8 seconds for a picture every 10 seconds it would keep a computer busy all day. It would need pictures only after a change, or a faster way to run it. For Windows, the engine of the system is the one to try first, and PaddleOCR the second.

## When it is not known whether a password field is active

Solum's rule is the same everywhere: **not known counts as yes, and the picture is dropped whole.** `checkSecureField` in the core does that already, for every system. What a system calls "not known" is new:

| Case | Windows | Linux |
| --- | --- | --- |
| The app does not say | UI Automation then [answers FALSE by itself](https://learn.microsoft.com/en-gb/windows/win32/winauto/uiauto-propertiesforclients) for such a property. **That is not a no.** Only the question `GetCurrentPropertyValueEx`, without default values, tells the two apart. Drop | No role, or an unknown one. Drop |
| The app runs as administrator | It [cannot be asked](https://learn.microsoft.com/windows/win32/winauto/uiauto-securityoverview). Drop | Not looked at. Drop |
| A browser or an Electron app | Its tree is [off until somebody asks](https://chromium.googlesource.com/chromium/src/+/HEAD/docs/accessibility/overview.md). Drop until it answers | Chromium shows [only an empty frame](https://docs.rs/xa11y-linux/0.7.0/src/xa11y_linux/atspi.rs.html) unless it was started for this. Drop, so in practice **every** picture of a browser (I) |
| Accessibility is off | Does not exist (I) | The usual case: the switch is [the one that starts it at login](https://mail.gnome.org/archives/commits-list/2021-November/msg10238.html), and it is off on Ubuntu 24.04 (T). Drop everything |
| No answer in time, no focus, another app came in front | Drop | Drop |
| Wayland on GNOME or KDE | Does not exist | Not known which app is in front. **Drop everything, so no capture** |

"No password field" may be said only when **all** of this is true (I), as in `NativeSecureField.swift`: the focused control was found in time, it belongs to the window in front, it is of a kind that is known, and the answer was a real no. Asked before the picture, right after it, and after the recognition.

Two holes stay, and should be told to the person (I):

- **A terminal** has no password field when `sudo` asks. A Mac has a switch for that, secure input, which some terminals use. Nothing like it was found for Windows. Proposed: terminals are left out at first, and can be let in.
- **A field that the app draws itself**, such as a pad for a PIN, says nothing about itself anywhere.

## Text from the accessibility tree and from the picture

[screenpipe](https://docs.screenpipe.com/architecture) takes the tree first on a Mac and on Windows, and the picture only when the tree is empty. On Linux it says that Tesseract comes first, because the tree varies there. Its licence is commercial. Only its pages were read here, and nothing may be copied.

| | Tree | Picture |
| --- | --- | --- |
| How good | The letters themselves, no mistakes in reading (I) | See [above](#text-in-a-picture): from 2.5 % wrong to every fourth letter |
| How complete | Of 99 popular Mac apps, [36 % had a full tree, 46 % a part, 18 % none](https://arxiv.org/html/2507.16704v1). People looked at them. **No such count was found for Windows or Linux** | All that can be seen, also in games, remote desktops and pictures |
| Too much | Can hold what nobody sees: other tabs, text further down, hidden labels (I) | Only what was on the screen |
| Password | A field says what it is, so it can be left out alone (I) | A field shows dots, unless "show password" was pressed (I) |
| Processor | Reading it is cheap, but the apps pay (I): in Chromium it "[can impact loading times, performance, and battery life](https://developer.chrome.com/blog/chromium-accessibility-performance.md.txt)". How much is "not yet known" | 1.8 to 8 s for a picture with a free engine, see above. Not known for Windows |
| Fits the timeline | Needs a picture anyway, and positions | Picture and text come from one moment |
| Same as on a Mac | No. Solum reads the picture there | Yes |

screenpipe names 5 to 10 % of the processor all day on [two](https://docs.screenpipe.com/architecture) of its [pages](https://www.mintlify.com/screenpipe/screenpipe/advanced/performance), with 8.1 % on an Intel i7-12700K and 7.8 % on a Ryzen 9 5900X. It does not say when that was measured, and the two pages differ on memory, 0.6 GB and 1.1 to 1.4 GB. **It is the only number for a whole day that was found.**

**Recommendation (I):** keep the picture as the source, on every system, for one reason above the others: what Solum keeps is then what the person saw. The question for the password field wakes the tree of a browser anyway, so its cost is there in both cases. Measure the tree beside it in the first week. If it is much better in Korean and Japanese on Windows, use it for the text and only for what lies inside the visible part of the window.

## Speech to text

**whisper.cpp for both, as a helper beside `solumd`.** The [licence is MIT](https://github.com/ggml-org/whisper.cpp), for the engine and for the [models](https://huggingface.co/ggerganov/whisper.cpp). It runs on Windows and Linux, on the processor or on graphics cards of all makers through Vulkan, and finds pauses by itself. No rights and no question of the system: it gets a file and gives text (I). This is what [#184](https://github.com/hyungchulc/solum/issues/184) names.

| Model | [File](https://huggingface.co/ggerganov/whisper.cpp) | Korean, wrong words | Japanese, wrong words |
| --- | --- | --- | --- |
| small | 466 MB, or 181 packed | [19.6 %](https://arxiv.org/pdf/2212.04356) | [12.0 %](https://arxiv.org/pdf/2212.04356) |
| medium | 1.5 GB, or 514 MB packed | [16.4 %](https://arxiv.org/pdf/2212.04356) | [7.1 %](https://arxiv.org/pdf/2212.04356) |
| large-v2 | 2.9 GB for a [large one](https://github.com/ggml-org/whisper.cpp) | [14.3 %](https://arxiv.org/pdf/2212.04356) | [5.3 %](https://arxiv.org/pdf/2212.04356) |
| **large-v3-turbo** | 1.5 GB, or **547 MB packed** | [26.8 % of words, 7.6 % of characters](https://huggingface.co/ghost613/whisper-large-v3-turbo-korean), on another test and by somebody who then improved it | Not found |

- The first three lines are read sentences (FLEURS), by the makers. Korean counts badly in words, because its spaces are a matter of taste (I). A meeting is harder than read sentences (I).
- The packed forms were not measured in these sources.
- **Start with large-v3-turbo packed, and small packed for weak computers (I).** The person chooses before 547 MB are loaded.
- **Speed is open.** The only report found is for two laptops: a "[realtime factor](https://phoronix.com/news/whisper-cpp-1.8.3-12x-perf)" of about 0.3 on the processor alone, and 12 times faster with the graphics part of it. The model is not named. The 12 times fit only when 0.3 means slower than real time (I). Then an hour of meeting takes three hours without that part: good enough for a transcript over night, not for captions. Point 7 of the first week answers it.

| Other engine | Why not first |
| --- | --- |
| [Speech recognition of Windows AI](https://learn.microsoft.com/he-il/windows/ai/apis/speech-recognition) | On the computer, also without an NPU, but [experimental](https://learn.microsoft.com/windows/ai/apis/), only from Windows 11 24H2, with a package identity, and the page names no languages |
| [Dictation of Windows](https://learn.microsoft.com/en-us/windows/apps/develop/input/speech-recognition) | "A remote web service performs the recognition" |
| The engine in WebView2 | In Edge it is a service that can [fail with a network error](https://techcommunity.microsoft.com/discussions/edgeinsiderdiscussions/web-speech-api-not-working-in-edge-v-147/4514880). A [local one](https://learn.microsoft.com/en-us/microsoft-edge/web-platform/speech-recognition-api) is in the test versions of Edge, with Korean and without Japanese. The page does not mention WebView2. Solum already asks `available()` for a local one, so it would be used by itself once it comes (I) |
| The engine in WebKitGTK | Off (T) |
| [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) | The second choice: Apache 2.0, both systems, and a model that writes Korean **while** somebody speaks. Good for captions. The licence of each model has to be looked at |

## What can be the same, and where the border runs

| Same on all systems, in `packages/core` and `packages/daemon` | One for each system |
| --- | --- |
| All rules for storing: `NativeCaptureWriter`, apps and words that are left out, `checkSecureField`, `removeSecrets`, incognito | Which window is in front, and the list of the visible ones |
| Tickets, the interval, stop and pause | The picture, in memory only |
| The typed messages between `solumd` and the helper | The answer clear, secure or not known |
| Meetings: lease, WAV, the end, transcript, summary | The sound: microphone and call, as PCM with 16 kHz |
| whisper.cpp as a helper, its models, and the rules for a file (`nativeSpeechOwner.ts`) | On a Mac Apple's engine stays, because it is there |
| All texts and screens | What `computerAbilities` says of the system |

- **The border is the line that exists:** a small helper that gives text, time and context, and never decides. It asks before each picture. The core decides again before it stores (I).
- A path of a program takes the place of the bundle ID. The rules compare names, so they need examples for Windows, such as `KakaoTalk.exe` (I).
- A helper in Rust fits, because the app has Rust already (I). It could be one crate for Windows with capture and sound, and a second one for the sound on Linux.
- What proves that a helper is ours is made for a Mac today (signature of Apple, Unix socket). Windows needs its own way: a pipe that only the child gets, and the signature of the file (I).
- **Nothing of this is in the web view.** The page can neither start a capture nor say that there is no password field.

## What to try first

One week, thrown away afterwards. One Windows 11 computer without an NPU, with Korean, Japanese and English, and one with Ubuntu 26.04. Each point ends with a yes or a no:

1. **Password (the one that decides).** 20 programs, with browsers, Office, KakaoTalk, a password manager and a window of an administrator. In each: a password field, an ordinary one, and none. Yes when a password field is **never** called clear, and at least 8 of 10 ordinary cases are.
2. **Identity.** Solum from Tauri with an identity package and a test certificate. Yes when Windows asks once, no frame comes for an hour, and the recognition starts in Korean and Japanese.
3. **Text.** 60 windows, 20 in each language, at 100 and 150 %. The recognition of Windows, the tree and PaddleOCR against the text that was really there. Yes when Windows has at most 5 % wrong characters in Korean and in Japanese.
4. **A whole day.** One picture each 10 seconds while somebody works, on battery. Yes when it takes less than 5 % of the processor on average, and nobody notices the browser.
5. **Microphone.** "Record" in Solum on both computers, on Linux with a handler. Yes when ten minutes of sound are there.
6. **One app's sound.** A call in Teams and one in a browser, with music beside it. Yes when the call is there and the music is not.
7. **Speech.** Ten minutes of a meeting in Korean and in Japanese with large-v3-turbo packed, on the processor alone. Yes when it takes less than 30 minutes and two people who speak the language would keep the text.

If 1 is a no, stop capture on Windows and go on with 5 to 7. If only 3 is a no, try it once more with PaddleOCR.

## The order after that

Rough, for one maker with agents that help (I):

1. Speech with whisper.cpp for recordings that exist, on both systems: 1 to 2 weeks.
2. The microphone on Linux: some days.
3. Identity and signing for Windows: 1 week, without the wait for a certificate.
4. Capture on Windows: 3 to 5 weeks.
5. The sound of the call, Windows first, then Linux: 1 to 2 weeks each.

## Decisions for the owner

1. **No capture on Linux for now.** Proposed: yes, and the app says so. The other way is an extension for GNOME that Solum would have to keep.
2. **Windows 11 only** for capture and the sound of a call. Proposed: yes. All else stays open to Windows 10.
3. **A certificate for Windows**, and in whose name. Without one there is no identity, so no capture. It is also good for the installer.
4. **Rather drop too much.** "Not known" drops the picture also when that hits every tenth ordinary one, and terminals are left out at first. Proposed: yes, with the number of dropped ones shown.
5. **Picture or tree** as the source of the text. Proposed: the picture, and to decide again with the numbers of point 3.
6. **547 MB for speech**, loaded after a yes, from Hugging Face or from a place of our own? Proposed: Hugging Face with a checksum in Solum, because a place of our own is a server.
7. **When the call cannot be told from the rest**, such as several tabs of one browser: record nothing but the microphone, or ask each time? Proposed: ask each time.

## What was tried

On Ubuntu 24.04, with a virtual screen, without a window manager, a graphics card or a sound device:

- WebKitGTK 2.52.6 asked for its list of features, by a small program that opens no web view: `MediaDevices` and `enable-media-stream` on, `enable-webrtc` and `SpeechRecognition` off, `MediaCaptureRequiresSecureConnection` on. The scheme of Tauri is registered as secure by `wry`.
- X11: a made-up window with a password field, and a second program that read its title, process and picture. The role of the field was asked inside of its own program.
- The default of `toolkit-accessibility`, from the schema that is installed. The sizes of the packages, from the package list.

**Not tried:** a microphone, a portal, PipeWire, AT-SPI between two programs, any engine for text or speech, any browser, and everything on Windows.

## Not looked at

Windows on ARM. Desktops other than GNOME, KDE, Sway and Hyprland. Flatpak and AppImage, where [some of this does not work](https://github.com/2e3s/awatcher). Older ways to take a picture on Windows. Who speaks in a recording. The rules at work and the law on recording a call.

Open questions: how good Windows reads Korean and Japanese, how good any free engine reads Japanese on a screen, how many Windows programs answer the question for a password field, and what a day costs on battery.

## Sources and their age

Read on 2026-12-30. Where the reading was of a stored copy, its date is given. "Undated" means that the page shows none. The pages were read through a tool that answers questions about a page and quotes it, so check a quote at its page before you build on it.

| Source | Date |
| --- | --- |
| Microsoft: [the frame](https://learn.microsoft.com/en-us/uwp/api/windows.graphics.capture.graphicscapturesession.isborderrequired), [its capability](https://learn.microsoft.com/en-us/uwp/schemas/appxpackage/uapmanifestschema/element-uap11-capability), [screen capture](https://learn.microsoft.com/en-us/windows/apps/develop/media-authoring-processing/screen-capture), [one window](https://learn.microsoft.com/en-us/windows/win32/api/windows.graphics.capture.interop/nf-windows-graphics-capture-interop-igraphicscaptureiteminterop-createforwindow), [windows that stay out](https://learn.microsoft.com/windows/win32/api/winuser/nf-winuser-setwindowdisplayaffinity) | 2026-07-23, 2026-06-17, 2026-08-23, 2024-04-11, 2024-02-22. Copies of October to December 2026 |
| Microsoft: [Windows.Media.Ocr](https://learn.microsoft.com/uwp/api/windows.media.ocr), [an answer about it](https://learn.microsoft.com/en-us/answers/questions/4354/is-the-ocr-api-supported-from-win32-applications-w), [language packages](https://learn.microsoft.com/windows-hardware/manufacture/desktop/features-on-demand-language-fod), [Text Extractor](https://learn.microsoft.com/windows/powertoys/text-extractor) | 2020-12-08, 2020-01-06, 2021-11-16, 2026-10-21 |
| [List of Windows packages](https://powershellgallery.com/packages/OSD/21.3.9.2/Content/Dictionary/Get-MyWindowsCapability.json), in a module by others | Undated, version 21.3.9 |
| Microsoft: [Windows AI](https://learn.microsoft.com/windows/ai/apis/), its [text](https://learn.microsoft.com/windows/ai/apis/text-recognition) and [speech](https://learn.microsoft.com/he-il/windows/ai/apis/speech-recognition) | 2026-11-27, 2026-10-01, 2026-07-07. Copies of October 2026 for the last two |
| Microsoft: [identity](https://learn.microsoft.com/en-us/windows/apps/desktop/modernize/grant-identity-to-nonpackaged-apps), [guide for Tauri](https://learn.microsoft.com/en-us/WINDOWS/APPS/dev-tools/winapp-cli/guides/tauri) | 2026-10-03, 2026-10-07. Copies of 2026-11-14 and 12-01 |
| Tauri: [installers for Windows](https://v2.tauri.app/distribute/windows-installer/), [media in WebKitGTK](https://github.com/orgs/tauri-apps/discussions/8426), [WebRTC](https://github.com/tauri-apps/wry/issues/85) | 2026-12-22. Copies of 2026-10-27 for the last two |
| Microsoft: [password property](https://learn.microsoft.com/en-us/windows/desktop/api/UIAutomationClient/nf-uiautomationclient-iuiautomationelement-get_currentispassword), [default values](https://learn.microsoft.com/en-gb/windows/win32/winauto/uiauto-propertiesforclients), [security](https://learn.microsoft.com/windows/win32/winauto/uiauto-securityoverview) of UI Automation | 2021-10-05, 2025-07-14, 2026-02-19 |
| Microsoft: [the program in front](https://devblogs.microsoft.com/oldnewthing/20131202-00/?p=2503), by Raymond Chen | 2013-12-02 |
| Microsoft: [loopback](https://learn.microsoft.com/en-us/windows/win32/coreaudio/loopback-recording?redirectedfrom=MSDN), [of one program](https://learn.microsoft.com/en-us/samples/microsoft/windows-classic-samples/applicationloopbackaudio-sample/) | 2025-04-16, 2026-02-19 |
| Microsoft: [permissions in WebView2](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2permissionrequestedeventargs3), [microphone settings](https://support.microsoft.com/en-US/Windows/privacy/turn-on-app-permissions-for-your-microphone-in-windows), [dictation](https://learn.microsoft.com/en-us/windows/apps/develop/input/speech-recognition) | 2026-12-29, 2026-07-29, 2026-07-11 |
| [Copy of a post for administrators](https://www.elevenforum.com/t/get-ready-for-per-app-camera-microphone-and-location-controls-in-windows-11.51694/) by Microsoft on new questions. The [post itself](https://techcommunity.microsoft.com/blog/windows-itpro-blog/giving-you-more-control-over-camera-microphone-and-location/4559374) showed only its summary | September 2026, with builds up to 2026-10-30 |
| Edge: [local speech](https://learn.microsoft.com/en-us/microsoft-edge/web-platform/speech-recognition-api), [reports about the service](https://techcommunity.microsoft.com/discussions/edgeinsiderdiscussions/web-speech-api-not-working-in-edge-v-147/4514880) | 2026-11-23, April to June 2026 |
| Wails: [permissions](https://v3.wails.io/features/windows/permissions), a program like Tauri | 2026-10-05 |
| Chromium: [accessibility](https://chromium.googlesource.com/chromium/src/+/HEAD/docs/accessibility/overview.md), [its cost](https://developer.chrome.com/blog/chromium-accessibility-performance.md.txt) | Undated |
| Portal: [ScreenCast, version 6](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.ScreenCast.html) | Copy of 2026-12-30 |
| GNOME: [titles when restoring](https://lists.gnome.org/archives/commits-list/2022-March/msg06588.html), [sign for sharing](https://lists.gnome.org/archives/commits-list/2022-August/msg00179.html), [app in front](https://gitlab.gnome.org/GNOME/gnome-shell/-/issues/5446), [accessibility under Wayland](https://blogs.gnome.org/a11y/2024/06), [start of its bus](https://mail.gnome.org/archives/commits-list/2021-November/msg10238.html), [roles](https://docs.gtk.org/atspi2/enum.Role.html) | 2022-03-18, 2022-07-27, undated, 2024-06-18, November 2021, version 2.52 |
| KDE: [restoring](https://bugs.kde.org/show_bug.cgi?id=504931), [protocol of the others](https://bugs.kde.org/show_bug.cgi?id=502647), [its own](https://wayland.app/protocols/kde-plasma-window-management) | Last change 2026-09-15 and 2025-12-10, undated |
| End of X11: [GNOME](https://itsfoss.com/news/gnome-50-release/), [Ubuntu](https://discourse.ubuntu.com/t/ubuntu-25-10-drops-support-for-gnome-on-xorg/62538), [KDE](https://linuxiac.com/kde-plasma-6-8-released-drops-x11-sessions-after-30-years-of-kde/) | 2026-03-19, 2025-06-10, 2026-10-14 |
| [Window managers under X11](https://specifications.freedesktop.org/wm-spec/1.3/ar01s03.html), [awatcher](https://github.com/2e3s/awatcher), [xa11y](https://docs.rs/xa11y-linux/0.7.0/src/xa11y_linux/atspi.rs.html) | Version 1.3, copies of 2026-12-08 and 2026-11-13 |
| PipeWire: [example](https://docs.pipewire.org/audio-capture_8c-example.html), [plugin for OBS](https://obsproject.com/forum/resources/pipewire-audio-capture.1458/update/4735/) | Version 1.6.12, notes of 2022 |
| Text in Korean: [three engines](https://wikidocs.net/441170), [Tesseract](https://wikidocs.net/441117), [sizes](https://wikidocs.net/441124), chapters of one book | 2026-10-05 |
| [Tesseract](https://github.com/tesseract-ocr/tesseract/blob/main/README.md) | Copy of 2026-10-07 |
| PaddleOCR: [PP-OCRv5](http://www.paddleocr.ai/main/en/version3.x/algorithm/PP-OCRv5/PP-OCRv5.html), [table of models](https://paddlepaddle.github.io/PaddleX/3.7/en/module_usage/tutorials/ocr_modules/text_recognition.html), [Korean model](https://huggingface.co/PaddlePaddle/korean_PP-OCRv5_mobile_rec) | Copy of 2026-12-30, version 3.7, copy of 2026-12-08 |
| [Free engines in Japanese](https://book.st-hakky.com/en/purpose/free-ocr-software-comparison-japanese-accuracy-offline) | 2026-11-25 |
| [Trees of Mac apps](https://arxiv.org/html/2507.16704v1) | 2025-07-22 |
| screenpipe: [how it is made](https://docs.screenpipe.com/architecture), [performance](https://www.mintlify.com/screenpipe/screenpipe/advanced/performance) | Undated |
| [whisper.cpp](https://github.com/ggml-org/whisper.cpp), [its models](https://huggingface.co/ggerganov/whisper.cpp), [its speed](https://phoronix.com/news/whisper-cpp-1.8.3-12x-perf) | Copies of 2026-11-06 and 12-27, 2026-01-15 |
| [Whisper, the paper](https://arxiv.org/pdf/2212.04356), [turbo in Korean](https://huggingface.co/ghost613/whisper-large-v3-turbo-korean), [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) | December 2022, copies of 2026-12-01 and 10-26 |
