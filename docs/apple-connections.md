# Apple device connections (macOS foundation)

This first slice creates a native-only Connections catalog. A platform permission, a successful local access check and an active data connector are deliberately different states. No sync or agent/model tool is enabled by an OS grant. Device permissions are not workspace backup settings.

| Service | Supported foundation | Next step before calling it a data connector |
| --- | --- | --- |
| Contacts | Nonprompting CNContactStore authorization status, explicit user request, explicit authorized container count. A lookup of people, started only by the user, over the scripting interface ([below](#apple-contacts)). Not yet tried with the real Contacts app | A test on the owner's Mac; picking a recipient from here, with a last look before anything is sent; no writes without separate approval |
| Calendar | EventKit status, explicit full-access request (macOS 14+ API, old API only on older OS); explicit count of available calendars. Events of chosen calendars, and changes back where the user allows it ([below](#calendar-and-reminders)). Not yet tried on a real Mac | A test on the owner's Mac; new events there |
| Reminders | EventKit separate reminders authorization, explicit count of available lists. Tasks of chosen lists, and changes back where the user allows it ([below](#calendar-and-reminders)). Not yet tried on a real Mac | A test on the owner's Mac; new tasks there |
| Location | Nonprompting status, explicit macOS Core Location permission request, and one position for one press or one question in Home, with a yes each time ([below](#location)). Not yet tried on a real Mac | A test on the owner's Mac; a use outside Home only with a design of its own; never background tracking |
| Mail | Explicit nonprompting read-event preflight for already-running Mail. A search in chosen mailboxes and a draft or a reply that is opened in Mail, all started only by the user, over the scripting interface ([below](#apple-mail)). Not yet tried with the real Mail app | A test on the owner's Mac; copying a mail into One DB; reading for the chat or an agent, with a grant of its own; no database reads |
| Messages | Not connected, and not planned as it is: macOS has a supported scripting way to send with Messages, and none to read | A supported way to read, should Apple make one. Until then iMessage goes over BlueBubbles, under Messaging Channels. No direct Messages database or blanket Full Disk Access |
| Notes | Read-only connection to chosen folders, started only by the user ([below](#apple-notes)). Not yet tried with the real Notes app | A test on the owner's Mac; reading for the chat or an agent, with a grant of its own |
| Photos | Nonprompting Photos authorization status, explicit read/write permission request; no asset query or count | Explicit separately scoped photo asset selection/read-only adapter, never infer access from permission alone |
| Custom connections | MCP server/OAuth configuration already exists separately | Per-server tool permissions and explicit data sharing; OS permission does not grant MCP/agent access |

The native bridge of the window returns only permission enums and, after a separate explicit local verification click, a count of contacts containers, calendars or reminder lists. This bridge never reads contact fields, calendar/reminder items, coordinates, message content or email bodies; does not write, sync, transfer or log them. Coordinates have a small bridge of their own, see [Location](#location). The app does not request anything on mount. Returning to the app from System Settings refreshes permission status only; historical local checks are cleared. Explicit OS Settings navigation uses a fixed per-service system URL (generic Privacy pane fallback), never an arbitrary URL. Late or unfocused native dispatch cannot request a new permission. Existing denied/restricted grants are not re-prompted. An OS grant may be broader than this narrow check, especially EventKit full access and Contacts: the UI says so. The OS grants permission to the app identity; remove it in System Settings > Privacy & Security. Future read/write use needs its own app-level opt-in and scope with appropriate permission ledger, account/OS grant recheck, and deletion/disconnection behavior.

For everything but [Calendar and Reminders](#calendar-and-reminders), [Apple Notes](#apple-notes), [Apple Contacts](#apple-contacts) and [Apple Mail](#apple-mail), the app uses the native framework interface in-process, without AppleScript, shell, direct protected database access or cloud provider. Tauri's bundled Info.plist includes the usage descriptions; packaged main-window origin is required. OS prompts and actual data checks have not been executed during automated tests. Before exposing this feature in a release, validate the exact signed bundle's Info.plist and permission lifecycle using a disposable macOS identity/account, granted/refused/revoked states, write-only Calendar and limited Contacts/Photos where available, and ensure a denied or unknown permission never becomes an access-checked state. Verify permission grants yourself; no automation should click the OS prompt. If later enabling Apple's App Sandbox, add only the required service-specific entitlements; this slice does not add new broad entitlements or enable sandbox itself.

Official references: [Contacts store and permission](https://developer.apple.com/documentation/contacts/accessing-the-contact-store), [EventKit access](https://developer.apple.com/documentation/eventkit/accessing-the-event-store), [EventKit macOS 14 migration](https://developer.apple.com/documentation/technotes/tn3152-migrating-to-the-latest-calendar-access-levels), [Reminders full access](https://developer.apple.com/documentation/eventkit/ekeventstore/requestfullaccesstoreminders%28completion%3A%29), [Core Location authorization](https://developer.apple.com/documentation/corelocation/requesting-authorization-to-use-location-services), [Apple Events usage description](https://developer.apple.com/documentation/bundleresources/information-property-list/nsappleeventsusagedescription), [Tauri macOS bundle Info.plist](https://v2.tauri.app/distribute/macos-application-bundle/).

SDK capability boundary: Photos exposes `PHPhotoLibrary.authorizationStatusForAccessLevel` and `requestAuthorizationForAccessLevel` on macOS 11+, without retrieving any assets. The Apple Events preflight API for Mail/Messages requires an already-running target and exact event class/ID, so this slice does not open those apps, ask for broad Automation, or claim they are connected. Their approved source-specific data flows remain separate.


Mail preflight uses the official Apple Event Manager `AEDeterminePermissionToAutomateTarget` with the already-running local Mail application PID and fixed `kAECoreSuite/kAEGetData`; `askUserIfNeeded=false`. No Apple Event is sent; no target is launched; the result is an observation of the requested event only, not a scoped mailbox grant or data connector. A missing/denied/unknown grant remains unavailable; nothing asks for Automation or Full Disk Access. The check is explicit, native main-window only, nonprompting and time-bounded at the UI boundary; the result expires on focus loss. Actual Apple Events read integration needs independently reviewed target-specific object scope, user authorization, a signed bundle authorization/entitlement plan and tests on a disposable mailbox; existing local automation using Mail's Envelope Index requires broad protected-data access and is not adopted here. The preflight itself reads nothing. What reads Mail and Notes is described below, and Messages stays unconnected; private databases, general-purpose scripting, existing personal bridges and account tokens are not reused.

See [Apple Event Manager preflight API](https://developer.apple.com/documentation/coreservices/3025784-aedeterminepermissiontoautomatet) and [Apple WWDC security guidance](https://developer.apple.com/videos/play/wwdc2019/701/).

## Calendar and Reminders

Connections, Calendars. Part of [#143](https://github.com/hyungchulc/solum/issues/143) and [#144](https://github.com/hyungchulc/solum/issues/144). What comes in and what goes back is in [calendar.md](calendar.md#calendar-and-reminders-of-this-mac). **It was not tried on a real Mac yet**: every test runs a made-up program, and the Mac code is only compiled.

**How it is asked.** solumd starts the program of the app itself once more, with the one word `--apple-calendar`. It gets one question as JSON over stdin, asks EventKit, says one answer as JSON over stdout, and ends (`apple_calendar.rs`, `apple_calendar.m`). No window opens. The program decides nothing: what the numbers and moments of EventKit mean is in `packages/core/src/calendar/macRows.ts`, with tests. An answer is at most 48 MB and has 60 seconds. Stop, switching off and closing Solum end the program.

**Why not a script, as for Notes.** Scripting the Calendar app is slow, gives a row only as its rule, and needs a permission of its own (Automation). A script can use EventKit too, but reminders come only through a completion block, and nothing that Apple has written says that a script in JavaScript can give one. A program that is compiled is checked against the headers of Apple by the Mac build of CI. **Why not in the running app:** solumd reads on its schedule and has no way to ask the window, and the window can be closed.

**The permission.** macOS keeps it for the app. The program is the one of the app, in its bundle and with its signature, so the texts of its `Info.plist`, its entitlements and what the user has allowed are its own. It never asks for the permission: it reads the status, and says when there is none. The question comes only from **Allow on Mac**, which the window asks. Only full access counts (macOS 14 and later); a yes to adding events alone is no yes to reading.

**Who can use it.** Another program could start the app with that word, such as with `open`, and would get the calendar with a permission that was given to Solum. So the program answers only when the program that has started it is the `node` in the same bundle, which is where solumd runs; everybody else gets a number and no data. That is why it does nothing in a development build. **This is no protection from a program that already runs as you.** Only the path of that `node` is compared, and not which script runs in it. So any program of yours, also one that an AI program has started for you, can start this `node` with a script of its own, and that script may then read and change what Solum may, once you have given Solum the permission. What macOS itself does in that case was not tried. Take the permission away in System Settings when you do not want that.

**A signed app.** With the hardened runtime, Apple has the entitlement `com.apple.security.personal-information.calendars` for both. Without it, macOS is expected to refuse without a question. It has to be in `Entitlements.plist` for a signed build.

**What it can change.** Only for `save` and `delete`, one item at a time, which solumd sends only for a calendar or list where the user has switched that on. The program refuses by itself what repeats, what has guests or an organizer, a calendar that macOS says is only for reading, and an item whose last change is another one than what solumd has read.

## Apple Notes

Connections, Apple Notes. Part of [#491](https://github.com/hyungchulc/solum/issues/491). **The real Notes app has not been tried yet**: every test runs a made-up `osascript`.

**How it is read.** solumd starts `/usr/bin/osascript` with one fixed script in JavaScript for Automation (`packages/core/src/connectors/appleNotesScript.ts`; how it is run is in `automation.ts` and `appleApp.ts`, for Contacts and Mail too). Folder ids, note ids and search words go in as JSON over stdin, never into the script or its arguments. The script only reads: it has no word that makes, changes, moves or deletes something. The database of Notes is never opened, and Full Disk Access is neither needed nor asked for. An answer is at most 40 MB, a search or a copy waits 60 seconds, the first question 120 seconds, because a person has to read it. Stop, closing the window and closing Solum end the program.

**When.** Never for showing the status, at a start or in a job. Only after Connect, Choose folders, Search, Show what would happen, and Copy, and for a question in Home once you have [let Home look here](connectors.md#home-looks-in-what-is-connected). What the screen says about the permission is how Notes answered last, with the time.

**The permission.** macOS asks once whether Solum may control Notes. osascript is a child of solumd, and solumd is one of the Solum app, so macOS asks for, and keeps the answer with, the app: `NSAppleEventsUsageDescription` is in its `Info.plist`. A solumd that was started in a terminal asks for the terminal instead. A signed app with the hardened runtime needs `com.apple.security.automation.apple-events` too, which Tauri takes from `Entitlements.plist` when it signs. A local build without a signature of its own can be asked again after each new build. When the answer was no, change it in System Settings, Privacy & Security, Automation.

The special signing for native capture (`scripts/capture-signed-stage.mjs`) gives the app the entitlements of the same `Entitlements.plist`, and none to its helpers. Its verifier wants exactly these: an app without one of them, or with another one, is not packed. Until 2026-12-31 it signed the app with none, and macOS would have refused Notes, Mail, Contacts, the position and the microphone in such a build without a question. `scripts/mac-app.test.mjs` compares the file, the list of the verifier and what the code uses.

**What is read.** First only the names of folders. Then, in the chosen folders and not in those within them: ids, titles, times and whether there is a password. For words that are not in a title, the text of the 300 newest other notes, for at most 20 seconds, and the screen says how many were not looked through. A note with a password is counted, and neither its title nor its text leaves the script.

**A copy.** Up to 50 notes at once, after a preview. They go through the importer for Markdown notes ([notes-import-export.md](notes-import-export.md)), with the id in Notes as what makes a note the same one. So a second copy makes no second record, a change there comes only where the user has changed nothing here, and one that is in the trash stays there, unless you choose to get a copy under another name. The record is text from elsewhere (provenance `file`), with the id, the folder and the times in Notes as properties. Lists, tables, links, bold, italic and code stay; colors, sizes and underlines do not. Notes is not known to say whether an item of a checklist is ticked. Pictures, drawings and files are not copied; their names are in the preview and in the property `attachments_not_copied`. The same note of iCloud has another id on another Mac, and is a note with the same title there.

**Disconnect** ends what is being read and forgets the folders. The choice is the row `appleNotes.choice` of the settings. It is in no export and no sync, and every restore deletes it, so nothing is read again before the user connects.

**In Home.** With the switch **Let Home look here**, the model that answers in Home can search the chosen folders and read a note it has found. No copy is made. A note with a password is only counted there too.

**Not there yet:** reading for an agent. The broker and its grants are for services of a signed-in account today.

## Apple Contacts

Connections, Apple Contacts. Part of [#490](https://github.com/hyungchulc/solum/issues/490). **The real Contacts app has not been tried yet**: every test runs a made-up `osascript`.

**What it is for.** To see which address or number of which person is the right one, and to copy it. Nothing in Solum sends to a person who was found here by itself.

**How it is read.** As Apple Notes: `/usr/bin/osascript`, one fixed script (`packages/core/src/connectors/appleContactsScript.ts`), the words over stdin, the same Stop and the same waits (120 seconds for the first question, 60 for a lookup), and at most 2 MB for an answer. It has a state and a switch of its own, so Notes can be connected without Contacts and the other way round.

**When.** Only after Connect and Search, and for a question in Home once you have [let Home look here](connectors.md#home-looks-in-what-is-connected). Connect asks for nothing but the number of people, which is enough for macOS to ask the user. Showing the screen asks nothing.

**What is read.** A lookup needs two characters that are no spaces. The script gets the names and the organizations of all people in one question each, compares them itself (composed or not, with or without the space in a Korean name, in any case, words in any order), and drops the rest when it ends. For the first 20 who fit it asks for the email addresses and phone numbers with their labels, at most 20 of each, and the time of the last change. The nearest names come first. More people, and more lines of one person, are said to be there. No photo, birthday, postal address, note or relation has a word in the script. Contacts does not say over this interface from which account (iCloud, Google, On My Mac) somebody is, so the source is only "Apple Contacts".

**In Home.** With the switch **Let Home look here**, a model can look somebody up to tell people apart. It gets the name and the organization of up to 8 people and that there are addresses or numbers, and an address or a number only when it asks for that kind because the question needs it.

**What stays.** Nothing of a person: no record and no log. An answer of Home keeps the name as the name of its source. The row `appleContacts.connection` of the settings has whether it is connected and how Contacts answered last. It is in no export and no sync, and every restore deletes it. **Disconnect** ends a lookup and deletes that row.

**The permission.** What is known: macOS keeps scripting of another app under Automation, with `NSAppleEventsUsageDescription`, once for Notes and once for Contacts, and shows the same text both times. The contacts themselves are guarded by a permission of their own, with `NSContactsUsageDescription`. Both texts are in `Info.plist` and speak of what Solum does. What is only believed, from reports of other users and not from a test: a script that controls Contacts makes macOS ask for both, one after the other. Then a no to the second one comes as an error number or as an address book with nobody in it, so the screen names both places, and says where to look when Contacts gives nobody at all.

**In a signed app.** With the hardened runtime, Apple has an entitlement for the contacts themselves, `com.apple.security.personal-information.addressbook`, and `Entitlements.plist` has it, with those for calendars and photos. **Allow on Mac** asks through the framework of macOS, and without the entitlement macOS is expected to refuse that without a question, so the button would do nothing. It allows nothing by itself: macOS still asks the user. Nobody has seen yet whether the script needs it too.

**Not there yet:** picking a recipient from here for something that Solum sends, with the exact person and account shown again before it goes; a lookup by address or number; and a use by an agent.

## Apple Mail

Connections, Apple Mail. Part of [#489](https://github.com/hyungchulc/solum/issues/489). **The real Mail app has not been tried yet**: every test runs a made-up `osascript`.

**What it is for.** To find a mail and read it without leaving Solum, and to write one here that you then send from Mail. Solum itself sends nothing through Mail.

**How it is asked.** As Apple Notes: `/usr/bin/osascript`, one fixed script (`packages/core/src/connectors/appleMailScript.ts`), everything else over stdin, the same Stop and the same waits (120 seconds for the first question, 60 for the others), and at most 4 MB for an answer. It has a state and a switch of its own.

**When.** Only after Connect, Choose mailboxes, Search, Read and Put a draft into Mail, and for a question in Home once you have [let Home look here](connectors.md#home-looks-in-what-is-connected). Showing the screen asks nothing.

**Mailboxes.** Connect asks for the names of accounts and mailboxes, at most 500, and for those of this Mac that are in no account. None is chosen to begin with, and up to 20 can be. A mailbox within another one counts only when it is chosen too. Mail gives a mailbox no id, so Solum knows it by its account and the names from the top, and one that gets another name has to be chosen again. Mail may list a mailbox that is within another one at the top as well. It is then there twice, and a mail in it is shown once.

**A search.** At most 20 mails, the newest first, with sender, subject, time and mailbox. Words are compared composed or not and in any case, as one text. Without words these are the newest. Up to 5,000 mails, a mailbox is asked for its senders, subjects and times in one question each. In a larger one Solum goes from the newest mail to older ones, one after the other, up to 2,000 or as long as there is time. That takes 25 seconds in all, shared by the mailboxes. After that, the texts of up to 100 of the newest other mails are looked through, for 12 seconds. The screen says how many mails were not looked at, and how many only by sender and subject.

**One mail.** Only one that the last search has shown. Its text comes as Mail gives it, without looks and pictures, up to 100,000 characters. It is believed, and not tested, that Mail gives the text of a mail that is only HTML as it shows it. If HTML comes after all, only its words are taken. When Mail gives no text, the screen says so. Attachments are named and never opened, saved or loaded.

**Read or unread.** The script has no word that marks a mail. It is believed, from what others report, that asking for the text does not make Mail take a mail for read. Because nobody has tested it here, the script looks: at the first unread mail whose text it asks for, it asks before and after whether it is read. If Mail has changed that, the screen says so, and a search asks for no other text.

**In Home.** With the switch **Let Home look here**, a model can search the chosen mailboxes and read a mail it has found, by the same limits as here, of which it gets at most 6 mails for a search and 6,000 characters of one. It can ask for days as well. What the script says about read and unread is told in the answer. A model has no way to a draft.

**A draft.** You write addresses, a subject and a text, or take the address of the shown mail with a press. What is put into Mail is shown below the fields, made by the same function that solumd goes by. Each address has to be one whole address (up to 20). There is no Cc and no Bcc here. Then Mail comes to the front with the new mail open. Mail chooses the account and may add a signature. Solum reads back who is in it, and says when that is something else than you saw, such as a Bcc to yourself from the settings of Mail. If Mail does not answer in time, the draft may still be there, so look before you try again. Text styles and attachments are not possible, and it is a new mail and no reply in the thread.

**A reply.** **Reply in Mail** beside the shown mail has Mail open its own reply to it, with Mail's `reply` word, so the thread, the quote and the signature are as Mail makes them. It is for the sender only, never for all. You write it there, because a text that comes from outside could take the quote away without anybody seeing it. Solum reads back who gets it. It says so, and warns when that is another address than the mail came from, as a mail can ask for, or when somebody else is in it. It has not been tried with the real Mail app.

**What stays.** Nothing of a mail or of a draft: no record, no index and no log. An answer of Home keeps the subject as the name of its source. The row `appleMail.connection` of the settings has the chosen mailboxes with their accounts, and how Mail answered last. It is in no export and no sync, and every restore deletes it. **Disconnect** ends what is being asked and deletes that row. Drafts in Mail stay.

**The permission.** Automation, as for Notes, once for Mail. macOS shows one text for all three apps, `NSAppleEventsUsageDescription`, and it says what Solum does in each. macOS lets a program that may control Mail also send with it, and has no smaller permission. That Solum does not is a matter of its script, not of macOS.

**Not there yet:** a copy of a mail in One DB, a text of yours put into a reply, a recipient from Apple Contacts, and a use by an agent.

## Messages

macOS lets a program send with the Messages app over its scripting interface, and has no supported way to read what is in it. Reading its private database would need Full Disk Access, and Solum does not do that. So the tile under Connections says that it is unavailable, and there is nothing to switch on. iMessage works over BlueBubbles, under Messaging Channels, which is a connection of its own.

## Location

Connections, Location. The other half of [#490](https://github.com/hyungchulc/solum/issues/490). **It has not been tried on a real Mac yet**: every test has a made-up Mac side, and the code for macOS is only compiled in CI.

**What it is for.** A question in Home that needs to know where the user is, such as "a bakery near me" or "the weather here". It is off at first.

**The way of a position.**

1. The user switches Location on. That is when macOS asks, and the only other time is "Where am I now?" when macOS has not asked yet.
2. For a turn in Home, the model is told that it can ask with `current_location`, and only when the user's own message needs that. It can ask once in a message, and only before anything of the workspace or the web was read, so that no text of somebody else can bring it to ask.
3. The answer waits. The window looks up one position (`apple_location_once`), rounds it, and shows the exact text that would go, the model, where that runs, and whether it can search the web with it.
4. **Allow once** hands the position and that text to solumd in one request. solumd makes the text again from the numbers and takes nothing else. It refuses a position that was looked up more than five minutes ago, one that is more exact than the user has chosen, and any when Location is off by then. A refused one leaves the question open.
5. The text goes to the model that was named, in this message only. When settings, workspace or model change before that, nothing is sent. The next question asks again: there is no yes for good.

Without a yes, the model is told that it did not get one, or why the Mac did not know, and answers without it. A question that waits ends after 15 minutes, with Cancel, and when Incognito begins. In Incognito nothing asks, because no tool is used there.

**How exact.** Rounded to two decimals, about 1 km, in `src-tauri/src/position.rs`, before the window gets it. Degrees of longitude get narrower towards the poles, so there the steps are wider. solumd rounds with the same rules (`packages/core/src/connectors/position.ts`), and both are tested with one list of places. macOS is asked for no more either (`kCLLocationAccuracyReduced`), so a position can be several kilometres off, and the text says how far. The exact position comes only when the user has chosen that and macOS allows it. `within about` is what macOS says of the measurement, and for a rounded one what rounding adds.

**When there is none.** Each has words of its own: not asked yet, not allowed, not allowed by whoever manages the Mac, Location Services off for the whole Mac, nothing within 20 seconds, and not known. A position that was measured more than five minutes before it was read is shown and sent as an old one, with its age.

**What stays.** The row `appleLocation.connection` of the settings has whether it is on and whether it may be exact. It is in no export and no sync, and every restore deletes it. The position itself is in no database, file or log. solumd has it only from the yes until the answer is written. "What leaves your computer" notes that a position went ("Where you were"), without the numbers. They are taken out of the exact words that the user may have chosen to keep, and out of the words and addresses of a web search. The audit log has the switch and each yes, without a place. No name of a place is looked up, because that would ask a server of Apple.

**What that does not cover.** The model and its service have what was sent, and so has the web search of that service if it used it. The program of a model can keep a history of its own ([incognito.md](incognito.md)). The answer stays in the chat like every other one. The model is asked to leave the numbers out and may name the area.

**Who can ask.** Only the main window of the packaged app has a way to the position, and only while it is in front. It goes from there over the app's own connection to its solumd. solumd cannot ask the window for one, and has no route that gives one. A program on this computer that can talk to solumd could put a question into Home. The user would see it, and nothing goes without their yes. No agent over MCP, scheduled job, messenger, meeting, other chat or plugin has it.

**The Mac side.** `apple_location.m` makes one `CLLocationManager` on the main thread and calls `requestLocation` once, which ends by itself. Nothing is watched. It is stopped after every answer, also after a timeout, and an answer that comes too late is dropped. It never asks for the permission: that is the older bridge, after a press.

**A signed app.** Both texts are in `Info.plist`: `NSLocationUsageDescription` and `NSLocationWhenInUseUsageDescription`. With the hardened runtime, Apple has an entitlement for this, `com.apple.security.personal-information.location`, and `Entitlements.plist` has it. Tauri switches the hardened runtime on for every build with a signing identity, also with the ad hoc one (`APPLE_SIGNING_IDENTITY=-`), and without the line macOS is expected not to ask there and to give no position. It allows nothing by itself: macOS still asks the user. A local build without an identity has no hardened runtime. The special signing for native capture has it too, as with Notes. macOS can ask again after a new local build.

**Taking it back.** The switch counts at once, also for a question that waits. The permission is in System Settings, Privacy & Security, Location Services.

References: [requestLocation](https://developer.apple.com/documentation/corelocation/cllocationmanager/requestlocation()), [accuracyAuthorization](https://developer.apple.com/documentation/corelocation/cllocationmanager/accuracyauthorization), [location entitlement](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.personal-information.location).
