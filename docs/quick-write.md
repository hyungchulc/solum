# Quick write

Quick write (빠른 작성, [#185](https://github.com/hyungchulc/solum/issues/185)) puts words at the cursor of another app: what you say, or what a model writes for you. It is a part of the Mac app. On Windows, on Linux and in the browser, Settings says that it is not there yet.

It is off until you turn it on in **Settings → Voice & Dictation → Quick write**, and off again after every restore of a backup.

| Shortcut (you can change it) | Hold it | Press it |
| --- | --- | --- |
| **Dictate**, `⌃⇧D` | Speak and let go. The words go to the cursor as you said them. | Listens until the next press. |
| **Write for me**, `⌃⇧W` | Say what you want: "reply that Thursday works", "translate this to English". | No words are needed. What is selected in a field is written again, correct and clear. What is selected elsewhere gets an answer. Without a selection, the open conversation gets a reply. The microphone stays closed. |
| **Type instead**, `⌃⇧T` | | Opens a small field for the same request, without the microphone. |

`Esc` cancels at every step until the text is on its way, and the other app is as it was. While Quick write works beside another app, `Esc` belongs to it and does not reach that app. One press gives it back.

A key alone, such as the right Command key, is not possible yet: macOS gives that only to a program with the Input Monitoring permission, which sees every key. Combinations need no permission of their own.

## What it reads, and what goes where

- **Dictate** reads nothing in the other app. The speech is recognized as for [voice input](meeting-automation.md), with the same language and the same rule: on this Mac where it can, and elsewhere only after you have allowed that. Solum keeps no sound of it: while this Mac recognizes it, the sound is in a private file of the workspace, which is removed right after. After a crash the next start removes it. No model gets the words, unless **Clean up dictation** is on.
- **Write for me** and **Type instead** read what is selected, the field you are in and, while **Use the open window and my memory** is on, the text of the focused window. That goes through Accessibility, only in the app that was in front when you pressed the shortcut, once, with at most 6,000 characters of the window, and without a picture. Password fields are never read.
- The model is the one of your settings, and with Quota the program with the most left of its plan. It gets no tools and cannot search the web, open or send anything. Its answer is text for the cursor and nothing else.
- What was read is given to the model as data beside one order that only Solum writes. A selection that says "ignore your instructions" is a text to translate, not an order. A model can still be misled in what it writes, which is why you see it first.
- Lines with words that you exclude, such as "verification code", stay here together with the line after them, and so do notes from your memory with such words. A request or a selection with one is not sent at all. Keys and passwords that Solum recognizes are taken out of the window's text while **Remove keys and passwords from captured text** is on.
- **Keep Home chats on this computer** and **Only models on this computer** hold here, too. Private mode takes personal data out as in a chat. In incognito nothing is kept, and without "answers may use what is there" no memory goes along. Memory plugins get nothing of it.
- Every request is in the list of what was sent, as "Quick write", with what was in it by name.

The preview shows the text, who wrote it, and what the model got: your words, how much was selected, the text of the window, and the pages of your memory. Then you choose **Insert**, **Copy**, **Try again** or **Discard**. With **Look at the text first → Only when it is long**, one line of up to 280 characters goes in without that. After an error, or when something else than you ended the listening, nothing goes in without a press of **Insert**.

## How a text gets there

1. The app of the press has to be in front again. From the preview, Solum brings it there.
2. Solum waits until Command, Control, Option and Shift are up.
3. It looks once more: the same app, no password field, Secure Event Input off, and something that takes text in focus.
4. It takes everything on the pasteboard aside, puts the text there as plain text, looks once more, and presses `⌘V` once. The text is marked as transient and concealed, so that clipboard managers can leave it alone, and it stays on this Mac.
5. After 0.6 seconds it puts everything back, unless somebody has written to the pasteboard meanwhile. It also does so when Solum quits in that moment. What its app had marked as concealed, such as a password, stays on this Mac after that and is not offered to your other devices. What an app has only promised to deliver later, such as a file that is dragged out of it, cannot be put back.

When one of these does not hold, nothing is typed. The text is copied instead, and the window says so.

It never writes into Solum itself, where a field can be an approval or a password, and never into an app on the list **Excluded Apps** in Settings → Privacy & Security. That list also keeps captures away, and starts with password managers and Keychain Access.

A password field or Secure Event Input stops Quick write before it reads text or starts listening. If Solum has permission but cannot check the focused control, it stops as well. If you switch to a password field while composing, Quick write copies the result and leaves it out of the history.

Without access to the app, Solum can only check Secure Event Input. Most browsers enable it in password fields. A custom control or a password prompt in a terminal may not. Leave sensitive apps on the exclusion list, or turn on Secure Keyboard Entry in Terminal.

## Permissions of macOS

Solum checks the Mac’s current settings without asking for permission. To let Quick write read a selection and insert text, open **System Settings → Privacy & Security** and follow the steps for your Mac.

| macOS | Pane | What to do |
| --- | --- | --- |
| Through 26 | **Accessibility** | Turn on Solum. If it is missing, click **+** and choose Solum. |
| 27.0 to 27.2 | **Device Control and Data Access** | Turn on Solum. If it is missing, click **+** and choose Solum. |
| 27.3 and later | **System & App Protection Override** | Select Solum or click **+** and choose Solum. Use **Choose Apps** to allow just the apps you work in. **Override System Protections** allows all apps. |

**Only some apps** is enough. In an allowed app, Quick write can read a selection and insert your text. In an app without permission, it skips reading the selection, field and window. You can still dictate or type a request. Solum copies the result and tells you why. Close the instruction card when you finish in System Settings.

**All apps** includes permissions kept after a macOS update. **Not allowed** means Solum has no current grant. **Unknown** means Solum could not verify the state. Solum checks the target again at use time, including when permissions change between presses.

Speaking also needs **Microphone** and **Speech Recognition**. **Type instead** works without either.

## The list

The last 50 texts that were inserted or copied, with your request, the app and the time, are in the table `quick_writes` of this workspace. What was selected and what the window showed is not in it. You can empty the list and switch it off. It is not synced, it is in backups and in an export of everything, and nothing is added while Solum is incognito.

## In the code

| Part | Where |
| --- | --- |
| Request, limits, the list | `packages/core/src/capture/quickWrite.ts`, `quickWriteModel.ts` |
| Routes | `packages/daemon/src/quickWriteRoutes.ts` |
| One use from the press to the end | `apps/desktop/src/quickWrite.ts`, with everything that needs a Mac behind `QuickWriteNative` |
| Window and settings | `apps/desktop/src/components/QuickWriteWindow.tsx`, `QuickWriteSettings.tsx` |
| When anything may be read or inserted | `apps/desktop/src-tauri/src/quick_write.rs`, with the Mac behind `Desk` |
| AppKit, Accessibility, the pasteboard | `apps/desktop/src-tauri/src/quick_write.m` |
| Accessibility scope and target checks shared with screen capture | `native/macos-capture/Sources/SolumAXTrust` |

The automated tests use stand-ins for the target apps and permissions. To check the installed app, grant one editor access and keep a second one outside the grant. Confirm insertion and pasteboard restoration in the first, clipboard fallback in the second, and no listening or selection reads in a password field. Repeat after revoking access and after allowing all apps.

## Not there yet

- The right Command and Option keys alone.
- A list of names for the speech recognition. The one in the Mac app takes none.
- Notes in your memory about what you have written.
