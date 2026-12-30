# Apple device connections (macOS foundation)

This first slice creates a native-only Connections catalog. A platform permission, a successful local access check and an active data connector are deliberately different states. No sync or agent/model tool is enabled by an OS grant. Device permissions are not workspace backup settings.

| Service | Supported foundation | Next step before calling it a data connector |
| --- | --- | --- |
| Contacts | Nonprompting CNContactStore authorization status, explicit user request, explicit authorized container count. A lookup of people, started only by the user, over the scripting interface ([below](#apple-contacts)). Not yet tried with the real Contacts app | A test on the owner's Mac; picking a recipient from here, with a last look before anything is sent; no writes without separate approval |
| Calendar | EventKit status, explicit full-access request (macOS 14+ API, old API only on older OS); explicit count of available calendars | Read selected calendars, bounded date window, stable IDs and conflict receipts; #143 adapter integration |
| Reminders | EventKit separate reminders authorization, explicit count of available lists | Selected-list tasks, stable IDs and conflict receipts; #144 adapter integration |
| Location | Nonprompting status and explicit macOS Core Location permission request; no location acquisition | One-shot foreground purpose and explicit opt-in; no background tracking by default |
| Mail | Explicit nonprompting read-event preflight for already-running Mail. A search in chosen mailboxes and a draft that is opened in Mail, both started only by the user, over the scripting interface ([below](#apple-mail)). Not yet tried with the real Mail app | A test on the owner's Mac; copying a mail into One DB; reading for the chat or an agent, with a grant of its own; no database reads |
| Messages | Not connected, and not planned as it is: macOS has a supported scripting way to send with Messages, and none to read | A supported way to read, should Apple make one. Until then iMessage goes over BlueBubbles, under Messaging Channels. No direct Messages database or blanket Full Disk Access |
| Notes | Read-only connection to chosen folders, started only by the user ([below](#apple-notes)). Not yet tried with the real Notes app | A test on the owner's Mac; reading for the chat or an agent, with a grant of its own |
| Photos | Nonprompting Photos authorization status, explicit read/write permission request; no asset query or count | Explicit separately scoped photo asset selection/read-only adapter, never infer access from permission alone |
| Custom connections | MCP server/OAuth configuration already exists separately | Per-server tool permissions and explicit data sharing; OS permission does not grant MCP/agent access |

The native bridge returns only permission enums and, after a separate explicit local verification click, a count of contacts containers, calendars or reminder lists. The bridge never reads contact fields, calendar/reminder items, coordinates, message content or email bodies; does not write, sync, transfer or log them. The app does not request anything on mount. Returning to the app from System Settings refreshes permission status only; historical local checks are cleared. Explicit OS Settings navigation uses a fixed per-service system URL (generic Privacy pane fallback), never an arbitrary URL. Late or unfocused native dispatch cannot request a new permission. Existing denied/restricted grants are not re-prompted. An OS grant may be broader than this narrow check, especially EventKit full access and Contacts: the UI says so. The OS grants permission to the app identity; remove it in System Settings > Privacy & Security. Future read/write use needs its own app-level opt-in and scope with appropriate permission ledger, account/OS grant recheck, and deletion/disconnection behavior.

For everything but [Apple Notes](#apple-notes), [Apple Contacts](#apple-contacts) and [Apple Mail](#apple-mail), the app uses the native framework interface in-process, without AppleScript, shell, direct protected database access or cloud provider. Tauri's bundled Info.plist includes the usage descriptions; packaged main-window origin is required. OS prompts and actual data checks have not been executed during automated tests. Before exposing this feature in a release, validate the exact signed bundle's Info.plist and permission lifecycle using a disposable macOS identity/account, granted/refused/revoked states, write-only Calendar and limited Contacts/Photos where available, and ensure a denied or unknown permission never becomes an access-checked state. Verify permission grants yourself; no automation should click the OS prompt. If later enabling Apple's App Sandbox, add only the required service-specific entitlements; this slice does not add new broad entitlements or enable sandbox itself.

Official references: [Contacts store and permission](https://developer.apple.com/documentation/contacts/accessing-the-contact-store), [EventKit access](https://developer.apple.com/documentation/eventkit/accessing-the-event-store), [EventKit macOS 14 migration](https://developer.apple.com/documentation/technotes/tn3152-migrating-to-the-latest-calendar-access-levels), [Reminders full access](https://developer.apple.com/documentation/eventkit/ekeventstore/requestfullaccesstoreminders%28completion%3A%29), [Core Location authorization](https://developer.apple.com/documentation/corelocation/requesting-authorization-to-use-location-services), [Apple Events usage description](https://developer.apple.com/documentation/bundleresources/information-property-list/nsappleeventsusagedescription), [Tauri macOS bundle Info.plist](https://v2.tauri.app/distribute/macos-application-bundle/).

SDK capability boundary: Photos exposes `PHPhotoLibrary.authorizationStatusForAccessLevel` and `requestAuthorizationForAccessLevel` on macOS 11+, without retrieving any assets. The Apple Events preflight API for Mail/Messages requires an already-running target and exact event class/ID, so this slice does not open those apps, ask for broad Automation, or claim they are connected. Their approved source-specific data flows remain separate.


Mail preflight uses the official Apple Event Manager `AEDeterminePermissionToAutomateTarget` with the already-running local Mail application PID and fixed `kAECoreSuite/kAEGetData`; `askUserIfNeeded=false`. No Apple Event is sent; no target is launched; the result is an observation of the requested event only, not a scoped mailbox grant or data connector. A missing/denied/unknown grant remains unavailable; nothing asks for Automation or Full Disk Access. The check is explicit, native main-window only, nonprompting and time-bounded at the UI boundary; the result expires on focus loss. Actual Apple Events read integration needs independently reviewed target-specific object scope, user authorization, a signed bundle authorization/entitlement plan and tests on a disposable mailbox; existing local automation using Mail's Envelope Index requires broad protected-data access and is not adopted here. The preflight itself reads nothing. What reads Mail and Notes is described below, and Messages stays unconnected; private databases, general-purpose scripting, existing personal bridges and account tokens are not reused.

See [Apple Event Manager preflight API](https://developer.apple.com/documentation/coreservices/3025784-aedeterminepermissiontoautomatet) and [Apple WWDC security guidance](https://developer.apple.com/videos/play/wwdc2019/701/).

## Apple Notes

Connections, Apple Notes. Part of [#491](https://github.com/hyungchulc/solum/issues/491). **The real Notes app has not been tried yet**: every test runs a made-up `osascript`.

**How it is read.** solumd starts `/usr/bin/osascript` with one fixed script in JavaScript for Automation (`packages/core/src/connectors/appleNotesScript.ts`; how it is run is in `automation.ts` and `appleApp.ts`, for Contacts and Mail too). Folder ids, note ids and search words go in as JSON over stdin, never into the script or its arguments. The script only reads: it has no word that makes, changes, moves or deletes something. The database of Notes is never opened, and Full Disk Access is neither needed nor asked for. An answer is at most 40 MB, a search or a copy waits 60 seconds, the first question 120 seconds, because a person has to read it. Stop, closing the window and closing Solum end the program.

**When.** Never for showing the status, at a start, in a job or for a model. Only after Connect, Choose folders, Search, Show what would happen, and Copy. What the screen says about the permission is how Notes answered last, with the time.

**The permission.** macOS asks once whether Solum may control Notes. osascript is a child of solumd, and solumd is one of the Solum app, so macOS asks for, and keeps the answer with, the app: `NSAppleEventsUsageDescription` is in its `Info.plist`. A solumd that was started in a terminal asks for the terminal instead. A signed app with the hardened runtime needs `com.apple.security.automation.apple-events` too, which Tauri takes from `Entitlements.plist` when it signs. A local build without a signature of its own can be asked again after each new build. When the answer was no, change it in System Settings, Privacy & Security, Automation.

The special signing for native capture (`scripts/capture-signed-stage.mjs`) signs the app with no entitlement at all, and its verifier refuses any. In a build that is signed that way, macOS will not let Solum use Notes, and the screen says that it is not allowed. Changing that is a decision about the capture profile.

**What is read.** First only the names of folders. Then, in the chosen folders and not in those within them: ids, titles, times and whether there is a password. For words that are not in a title, the text of the 300 newest other notes, for at most 20 seconds, and the screen says how many were not looked through. A note with a password is counted, and neither its title nor its text leaves the script.

**A copy.** Up to 50 notes at once, after a preview. They go through the importer for Markdown notes ([notes-import-export.md](notes-import-export.md)), with the id in Notes as what makes a note the same one. So a second copy makes no second record, a change there comes only where the user has changed nothing here, and one that is in the trash stays there, unless you choose to get a copy under another name. The record is text from elsewhere (provenance `file`), with the id, the folder and the times in Notes as properties. Lists, tables, links, bold, italic and code stay; colors, sizes and underlines do not. Notes is not known to say whether an item of a checklist is ticked. Pictures, drawings and files are not copied; their names are in the preview and in the property `attachments_not_copied`. The same note of iCloud has another id on another Mac, and is a note with the same title there.

**Disconnect** ends what is being read and forgets the folders. The choice is the row `appleNotes.choice` of the settings. It is in no export and no sync, and every restore deletes it, so nothing is read again before the user connects.

**Not there yet:** reading for the chat or for an agent. The broker and its grants are for services of a signed-in account today, and a note of the user needs a yes of its own.

## Apple Contacts

Connections, Apple Contacts. Part of [#490](https://github.com/hyungchulc/solum/issues/490). **The real Contacts app has not been tried yet**: every test runs a made-up `osascript`.

**What it is for.** To see which address or number of which person is the right one, and to copy it. Nothing in Solum sends to a person who was found here by itself.

**How it is read.** As Apple Notes: `/usr/bin/osascript`, one fixed script (`packages/core/src/connectors/appleContactsScript.ts`), the words over stdin, the same Stop and the same waits (120 seconds for the first question, 60 for a lookup), and at most 2 MB for an answer. It has a state and a switch of its own, so Notes can be connected without Contacts and the other way round.

**When.** Only after Connect and Search. Connect asks for nothing but the number of people, which is enough for macOS to ask the user. Showing the screen asks nothing.

**What is read.** A lookup needs two characters that are no spaces. The script gets the names and the organizations of all people in one question each, compares them itself (composed or not, with or without the space in a Korean name, in any case, words in any order), and drops the rest when it ends. For the first 20 who fit it asks for the email addresses and phone numbers with their labels, at most 20 of each, and the time of the last change. The nearest names come first. More people, and more lines of one person, are said to be there. No photo, birthday, postal address, note or relation has a word in the script. Contacts does not say over this interface from which account (iCloud, Google, On My Mac) somebody is, so the source is only "Apple Contacts".

**What stays.** Nothing of a person: no record, no log, no model. The row `appleContacts.connection` of the settings has whether it is connected and how Contacts answered last. It is in no export and no sync, and every restore deletes it. **Disconnect** ends a lookup and deletes that row.

**The permission.** What is known: macOS keeps scripting of another app under Automation, with `NSAppleEventsUsageDescription`, once for Notes and once for Contacts, and shows the same text both times. The contacts themselves are guarded by a permission of their own, with `NSContactsUsageDescription`. Both texts are in `Info.plist` and speak of what Solum does. What is only believed, from reports of other users and not from a test: a script that controls Contacts makes macOS ask for both, one after the other. Then a no to the second one comes as an error number or as an address book with nobody in it, so the screen names both places, and says where to look when Contacts gives nobody at all.

**Open for a signed app.** With the hardened runtime, Apple has an entitlement for the contacts themselves, `com.apple.security.personal-information.addressbook`. Solum does not have it, because it lets the whole app read and write contacts, and nobody has seen yet whether a script needs it. If a signed build is refused although Contacts is allowed under Automation, this is the first thing to look at. The special signing for native capture has no entitlement at all, as with Notes.

**Not there yet:** picking a recipient from here for something that Solum sends, with the exact person and account shown again before it goes; a lookup by address or number; and a use by the chat or an agent, which needs a yes of its own.

## Apple Mail

Connections, Apple Mail. Part of [#489](https://github.com/hyungchulc/solum/issues/489). **The real Mail app has not been tried yet**: every test runs a made-up `osascript`.

**What it is for.** To find a mail and read it without leaving Solum, and to write one here that you then send from Mail. Solum itself sends nothing through Mail.

**How it is asked.** As Apple Notes: `/usr/bin/osascript`, one fixed script (`packages/core/src/connectors/appleMailScript.ts`), everything else over stdin, the same Stop and the same waits (120 seconds for the first question, 60 for the others), and at most 4 MB for an answer. It has a state and a switch of its own.

**When.** Only after Connect, Choose mailboxes, Search, Read and Put a draft into Mail. Showing the screen asks nothing.

**Mailboxes.** Connect asks for the names of accounts and mailboxes, at most 500, and for those of this Mac that are in no account. None is chosen to begin with, and up to 20 can be. A mailbox within another one counts only when it is chosen too. Mail gives a mailbox no id, so Solum knows it by its account and the names from the top, and one that gets another name has to be chosen again. Mail may list a mailbox that is within another one at the top as well. It is then there twice, and a mail in it is shown once.

**A search.** At most 20 mails, the newest first, with sender, subject, time and mailbox. Words are compared composed or not and in any case, as one text. Without words these are the newest. Up to 5,000 mails, a mailbox is asked for its senders, subjects and times in one question each. In a larger one Solum goes from the newest mail to older ones, one after the other, up to 2,000 or as long as there is time. That takes 25 seconds in all, shared by the mailboxes. After that, the texts of up to 100 of the newest other mails are looked through, for 12 seconds. The screen says how many mails were not looked at, and how many only by sender and subject.

**One mail.** Only one that the last search has shown. Its text comes as Mail gives it, without looks and pictures, up to 100,000 characters. It is believed, and not tested, that Mail gives the text of a mail that is only HTML as it shows it. If HTML comes after all, only its words are taken. When Mail gives no text, the screen says so. Attachments are named and never opened, saved or loaded.

**Read or unread.** The script has no word that marks a mail. It is believed, from what others report, that asking for the text does not make Mail take a mail for read. Because nobody has tested it here, the script looks: at the first unread mail whose text it asks for, it asks before and after whether it is read. If Mail has changed that, the screen says so, and a search asks for no other text.

**A draft.** You write addresses, a subject and a text, or take the address of the shown mail with a press. What is put into Mail is shown below the fields, made by the same function that solumd goes by. Each address has to be one whole address (up to 20). There is no Cc and no Bcc here. Then Mail comes to the front with the new mail open. Mail chooses the account and may add a signature. Solum reads back who is in it, and says when that is something else than you saw, such as a Bcc to yourself from the settings of Mail. If Mail does not answer in time, the draft may still be there, so look before you try again. Text styles and attachments are not possible, and it is a new mail and no reply in the thread.

**What stays.** Nothing of a mail or of a draft: no record, no index, no log, no model. The row `appleMail.connection` of the settings has the chosen mailboxes with their accounts, and how Mail answered last. It is in no export and no sync, and every restore deletes it. **Disconnect** ends what is being asked and deletes that row. Drafts in Mail stay.

**The permission.** Automation, as for Notes, once for Mail. macOS shows one text for all three apps, `NSAppleEventsUsageDescription`, and it says what Solum does in each. macOS lets a program that may control Mail also send with it, and has no smaller permission. That Solum does not is a matter of its script, not of macOS.

**Not there yet:** a copy of a mail in One DB, a reply in its thread, a recipient from Apple Contacts, and a use by the chat or an agent, which needs a yes of its own.

## Messages

macOS lets a program send with the Messages app over its scripting interface, and has no supported way to read what is in it. Reading its private database would need Full Disk Access, and Solum does not do that. So the tile under Connections says that it is unavailable, and there is nothing to switch on. iMessage works over BlueBubbles, under Messaging Channels, which is a connection of its own.
