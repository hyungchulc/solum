# Calendar integration

Issue #143. The goal is two-way sync between One DB records with dates and the calendars the person already uses: Apple,
Google, CalDAV and ICS subscriptions. This page describes what exists today: Solum **reads** the events of ICS subscriptions
and CalDAV accounts. The events of a CalDAV account go back too, in the calendars where the user has allowed that (see
[Writing events](#writing-events)), and so do its **tasks** (#144, see [Task lists](#task-lists)). Google Calendar and Google Tasks go the same way through the Google
account under Connections (see [Google Calendar and Google Tasks](#google-calendar-and-google-tasks)). On a Mac, what the
Calendar and Reminders apps have comes in too (see [Calendar and Reminders of this Mac](#calendar-and-reminders-of-this-mac)).

## Connecting a calendar

**Connections → Calendars → Add a calendar.** Only the user can do that, and each step is in the audit log with the host.

- **By its address**: `https://…/calendar.ics` or `webcal://…`. Such an address is often its own key, so it is stored like a
  password, and the database, the log and error messages have only its host.
- **An account** (CalDAV, RFC 4791): a server such as `caldav.icloud.com`, or a mail address or domain. Solum looks at the
  address itself, at the entry in the DNS (`_caldavs._tcp`, RFC 6764) and at `/.well-known/caldav`. None of the calendars
  is chosen at first. Sign-in is Basic over https, with a password for one app. There is no Digest and no OAuth.

Addresses and passwords are in `credentials-calendar` (the keychain or keyring where there is one, otherwise a file only this
account can read). They are not in the database, in a backup or in an export. After a restore, every calendar is off, and Solum
asks for the password again when it is not on the computer.

**Where the password goes.** Only over https, or to this computer, and only to the server that the user wrote. A redirect, an
address in an answer or a DNS entry that leads elsewhere is refused, with the name of the other host, so the user can write
that one. There are two exceptions: hosts under `icloud.com` among each other, because iCloud has the calendars of an account on
a host of its own, and a DNS entry that stays inside the domain that was written. A feed has no password, so its redirects are
followed, but never to this computer or into a private network.

## What comes in

Each event is a record of kind `event` with the provenance `web`: title, start, end, notes, and the properties `calendar`,
`location`, `link` (only http and https), `timeZone` and `calendarEvent` (the UID, with the day for one of a row).

- **Times.** A `TZID` can be an IANA name, one with a prefix in front, or one of the common names of Windows. Times without a zone are times
  of this computer. When the clocks change, the time on the wall counts. An all-day event has dates, and its end is the last day.
- **Window.** What ended more than 90 days ago does not come in. An event that repeats is there as single records up to 180
  days ahead, at most 400 of one row, and the window moves on by itself. A calendar
  brings at most 10,000 records in this window. Those that are over longer stay, and do not count.
- **Repeating.** `DAILY`, `WEEKLY`, `MONTHLY` and `YEARLY` with `INTERVAL`, `COUNT`, `UNTIL`, `BYDAY`, `BYMONTHDAY`, `BYMONTH`,
  `BYSETPOS` and `WKST`, with `RDATE`, `EXDATE` and moved or cancelled single ones. A record stands for one day of the row, so
  it stays the same one when the time of the row changes.
- **Telling.** Each calendar, subscription and task list has a switch for whether Solum tells before its events begin or when its tasks are due. It is off at
  first, because most calendars ring by themselves. An event that the user has declined has the property `answer` with `declined` and is never told. Solum
  knows that only when the name at the server is the mail address of the guest, and never for a subscription. See blueprint.md, 3.5.1.1.
- **Alarms** (`VALARM`) of an event or a task are shown in its record, as the property `alarms`: minutes before the date, the last one first. Counted are those that ring or show something
  between four weeks before and a day after. A mail, an alarm of a place and one that was switched off are not. Where Solum tells of that calendar or list, the alarm goes before the lead of the
  settings, and it is told once: of several alarms, at the last one. One at a fixed moment goes along when Solum moves the date.
- **Setting an alarm.** The form of a task or an event has a choice: none, at the time, 10 minutes, 1 hour or 1 day before, and for a whole day nine in the morning of that day or of the day before. An alarm that is there already and is none of these stays, and is
  shown as such, until another one is chosen. The choice takes the place of the alarms that Solum shows. An alarm by mail, one of a place and one that is switched off stay at the server as they are, and so does one for the same time, with its sound. It goes to the calendar
  or list by the same rules as every other field, so only where the user lets Solum write there, and for an event that repeats or has guests only after the question. An alarm that nobody has touched here is never written. For what is only in Solum, the choice goes before
  the lead of the settings, and without one the settings count.
- **Not understood**: another rule, `THISANDFUTURE`, an unknown zone, a damaged event. Nothing is guessed. Of such a row only the
  first date comes in, what was here stays, and the panel says how many there are and names up to five of them, by title and day. A title that the exclusion
  rules keep out is not shown.
- **Exclusion rules.** The keywords and the apps or sites for notifications count. When one is in the title or the place, the event
  stays out. When it is only in the notes, the event comes in without them, because many invitations to a call have a "passcode".
- It is data. No job, model or agent starts because of an event.

**Guests and other properties** are not stored, only how many guests there are. They stay at the server, because Solum changes only the lines that it knows.

## Changes and deletions

This is what happens in a calendar that Solum only reads. The panel says so.

- Solum keeps a digest of each field as it came last. A change of the user stays until that very field changes in the
  calendar. Then the calendar counts, and the history of the record has what the user wrote. It can be brought back there.
- What is deleted or cancelled in the calendar goes to the trash, by "calendar". When it comes back there, the same record comes back.
- What the user deletes in Solum does not come in again, and the calendar is not told.
- A feed drops what is over, so an event in the past that is missing in a feed stays.
- An event that is moved to another calendar is a new record there.
- **Removing** a calendar asks whether its records stay or go to the trash. When the same event is connected again later, a
  record that stayed is used again.

## Writing events

Each calendar of a CalDAV account has two more choices, once it is read. Both are off at first. A subscription has none of them.

1. **Write my changes to this calendar.** What was changed here before goes there too, where the calendar has nothing newer. For that, all of its
   events are read once more.
2. **Put new events into this calendar.** For one calendar at most, over all accounts, and only for events that are made from then on and have a date. What was read or imported
   from elsewhere and recorded meetings do not go there. A new event has no guests, and an alarm only when one was chosen for it. Its times are in UTC.

`packages/core/src/calendar/calendars.ts` reads and settles what both sides have changed, `eventWriting.ts` knows what the user has allowed and carries it out, and `events.ts`
makes the text. What it shares with the tasks is in `icsText.ts`.

| One DB | `VEVENT` |
| --- | --- |
| title, notes, the property `location` | `SUMMARY`, `DESCRIPTION`, `LOCATION` |
| start and end, with a time or as whole days | `DTSTART` with `DTEND` or `DURATION`, each in the zone and form that it has there already |
| the property `alarms` | `VALARM` with `ACTION:DISPLAY` or `AUDIO` |

- **What is not in this table stays at the server**, as for tasks. The status, the priority and the tags of a record stay here.
- **Never by itself**: an event that repeats or did, one with guests or an organizer, also in an alarm that sends a mail, one with another status than confirmed or tentative, one in a zone
  that Solum does not know, one with a part or a text at the limit of the parser, and every event of a server that gives no ETag. A server can send a mail
  to all guests about each change (RFC 6638), so no pass changes such an event or asks whether to delete it. The panel counts them. The first two can be changed by hand, see
  [below](#events-that-repeat-or-have-guests). What is changed in them without that stays here until that field changes there.
- **Both sides have changed.** This is decided for each field, with start and end as one. One that has changed on both sides is the newer one, by `LAST-MODIFIED` and the time of the record,
  and the other one is in the history of the record. Without `LAST-MODIFIED`, the calendar counts.
- **Never over something that Solum has not seen.** Right before it writes, Solum gets the file once more. It goes on only when that is the version that was read, and with `If-Match`.
  A field that the user has not changed is never written, also when its text means something else by now, such as a time without a zone after the computer has travelled.
- **Never twice.** A new event has the id of its record as its UID and in its file name, and is noted before it goes out with `If-None-Match`. When the answer is lost, the next pass finds it there or
  sends it again under the same name. By that id it is known again after its calendar was removed and connected again.
- **Deleted there**: the record goes to the trash. **Deleted here**: nothing happens there. The card asks about that one event: **Leave it in the calendar** or **Delete it in the calendar too**. An answer
  counts for that version of the event and for that time in the trash.
- **Much is missing at once**: as for tasks, counted in files. The other changes of the calendar still come in.
- **Not written**: a change that the server refuses, or that is no event, such as an end before the start, stays here and is counted. It is not sent again before the event changes.
- **The exclusion rules** are about what comes in. An event that they keep out in whole or in part is not written to.
- **Incognito**: nothing goes out. The next pass catches up.
- **After a restore**, no calendar is written to, and no yes to a deletion counts, until the user says so again.
- **Removing** the account moves only events that came from there to the trash, when that is chosen. Events that were made in Solum stay.
- Words that come from the server make a record `web`, also one that was made here.

A pass asks for nothing more than before when nothing waits. Otherwise it first asks whether the account may write there now.

## Events that repeat or have guests

No pass, no job and no agent ever changes such an event at the server on its own. A person can, in the event itself, and is asked **each time** (`eventChanges.ts` keeps
and sends these, and `rows.ts` makes the text):

- **An event that repeats**: *only this one*, *this one and all that follow*, *all of them*, or only in Solum. Deleting asks the same.
- **One with guests**: the server is asked at that moment who they are, and the names are shown. Only then there is a button that lets the change go out. The yes counts for exactly these
  guests and for two minutes. When the server cannot be reached until then, or somebody else was invited meanwhile, nothing goes out.

| What was chosen | What becomes of the file |
| --- | --- |
| only this one | a `VEVENT` with `RECURRENCE-ID` beside the row, made from the row with its alarms and everything else. One that is there already is changed. Deleted: an `EXDATE` |
| this one and all that follow | the row ends before it (`UNTIL`), and the rest is an event of its own with a new UID, what is left of `COUNT`, and the exceptions that belong to it. Deleted: only the end |
| all of them | the row itself. `UNTIL`, `EXDATE`, `RDATE` and `RECURRENCE-ID` move along with its time. A single one that has its own time or words keeps them. Deleted: the file |

- **Times** move on the wall of the zone of the row, so nine o'clock stays nine o'clock when the clocks change.
- **What cannot be done is not tried.** Each new text is read back and has to have exactly the dates that were meant. A rule with several days in a week, or such as the second Tuesday, cannot
  be moved to another day as a whole, and neither can one from a time to whole days. Then the calendar stays as it is, and the event says so. One time of it can always be moved.
- **Never over something that Solum has not seen**, with `If-Match`, as for single events. When both sides have changed the same field, the newer one counts. A deletion counts only for the version that was there at the yes.
- **Splitting takes two requests.** The new half goes first. When the second one fails or the answer is lost, the next pass looks at both files and ends it one way or the other, and nothing is there twice.
- **While it is on its way**, nothing of that file comes in, so no time of the row is there twice when a request was lost. A change can be taken back then too: the next pass looks how far it got.
- **Undo**, for a day, in the event and in the card of the calendar: the file is put back as it was, only while it is what the change has made of it. With guests it asks first, because they may hear of that too.
  For this the text of the file is in the database for that day.

**Agents** over MCP can ask to move or change an event with `db_change_event`. It is done only after a yes of the user, who sees each field as it is and as it would be, and for how much of the row. It takes the same
way as a change in the app, with the same Undo. One with guests is refused before anybody is asked, and once more at the yes. For tasks there is `db_change_task`, see [permissions](permissions.md#changes-of-agents-over-mcp).

## Task lists

The lists of a CalDAV account that can hold tasks (`VTODO`) are shown under **Task lists** in its card. An account that was
connected before shows them after **Look for new calendars**. There are three choices for each list, and all of them are off at first:

1. **Read it.** Its tasks come in as records of kind `task` with the provenance `web`. What was done more than 90 days ago does not.
2. **Write my changes to this list.** Without it, a change here stays here, as with events. With it, what was changed here before goes there too, where
   the list has nothing newer.
3. **Put new tasks into this list.** For one list at most, and only for tasks that are made from then on. Tasks that were read from elsewhere
   do not go there. When another list of the same account is chosen, what still waits goes there.

**New tasks of a project or a saved view** can have a list of their own, once that list may be written to: choose it under the list. It counts for tasks that are made from then on, and each project or view has one list.
A new task goes to exactly one list: where the one before it in its series is, then the one of its project (when it is part of one), then the one of a view that shows it at that moment, and then the one that takes new tasks.
A task that is in a list already stays there. Whoever takes the writing back from a list takes this back too, and so does a restore.

`packages/core/src/reminders/reminders.ts` plans each pass, `calendar/tasks.ts` is its CalDAV provider, and `calendar/taskLists.ts`
keeps which task is which record and carries the plan out.

| One DB | `VTODO` |
| --- | --- |
| title, notes | `SUMMARY`, `DESCRIPTION` |
| due date, with a time or as a whole day | `DUE`, in the zone and form that it has there already |
| priority high, medium, low | `PRIORITY` 1–4, 5 or none, 6–9. The number stays while the level stays |
| status done, and archived for a cancelled one | `STATUS`, with `COMPLETED` and `PERCENT-COMPLETE` |
| the property `alarms` | `VALARM`, counted from `DUE` |

- **What is not in this table stays at the server.** Solum changes only these lines in the text that it has just read, so tags, subtasks, an alarm that nobody has changed in Solum
  and what only another app knows are as they were. `DTSTART` moves along when it would not come before
  `DUE` any more, or when it is the same time, as Reminders of Apple writes it.
- **Both sides have changed.** This is decided for each field. One that has changed on one side is taken from there. One that has changed on both is the
  newer one, by `LAST-MODIFIED` and the time of the record, and the other one is in the history of the record. Without
  `LAST-MODIFIED`, the server counts.
- **Never twice.** The UID is what a task is known by. A new one from Solum has the id of its record as its UID and in its file name, and is noted
  before it goes out. When the answer is lost, the next pass finds it there or sends it again under the same name.
- **Never over something that Solum has not seen.** Each write has `If-Match`, or `If-None-Match` for a new one. When it has changed there in between, the next pass
  compares again.
- **Deleted there**: the record goes to the trash, by "calendar". One that the user takes out again is only here from then on.
- **Deleted here**: nothing happens there. The card asks about that one task, as long as it is in the trash: **Leave it there** or **Delete it
  there too**. When it has changed there after the yes, it is asked again.
- **Much is missing at once** (all of more than two tasks, or more than half of at least ten): Solum changes nothing and writes nothing until the tasks are there again
  or the user says what to do.
- **Only read**: a list for which the server gives no right to write (asked before each pass), and a task that repeats, has a `DURATION` in place of
  `DUE`, or has a text at the limit of the parser. What the user changes in such a task stays here until that field changes there.
- **Repeating there**: the task shows the rule of the list exactly as it is, and Solum changes nothing about it and makes no next one. When it was done here and the list goes on to the next date, it is open again. Once Solum does not read the
  list any more, or the account is removed and its tasks stay, Solum goes on with the rule itself.
- **Repeating in Solum**: the list gets the open one as a task without a rule, or two programs would each make the next one. When it is ticked off there, Solum makes the next and puts it into the same list, as long as that list takes new tasks.
- **Refused by the server**: that change stays here and is counted in the card. It is not sent again before the task changes, and the others go on.
- **The exclusion rules** count as for events. A task whose notes they keep out is not written to.
- **Incognito**: no task comes in and none goes out. The next pass catches up.
- **After a restore**, no list is written to, and no yes to a deletion counts, until the user says so again.
- **Removing** the account moves only tasks that came from there to the trash, when that is chosen. Tasks that were made in Solum stay.
- Words that come from the server make a record `web`, also one that was made here. No job, model or agent starts because of a task.

A pass first asks for the mark of the list (`sync-token` or `getctag`). Only when that has changed, or something here waits, are all its tasks
read. At most 10,000 of a list come in.

## Google Calendar and Google Tasks

**Connections → Calendars → Add a calendar → A Google account** takes an account that is signed in under Google Workspace, with the
user's own OAuth client. It needs the read access to Google Calendar or Google Tasks that is given there. Then:

1. None of the calendars and task lists is chosen at first, as with a CalDAV account.
2. All are read only. **Ask Google to let Solum change events** (or tasks) opens Google's page once more, for `calendar.events` or for
   `tasks` alone. These are capabilities of Solum itself (`own` in `connectors/registry.ts`): no grant, no broker and no agent can have
   them, and **Stop changing events at Google** ends the use of them. Google's own grant ends only when the account is disconnected.
3. After that, each calendar and each list has its own switches for changes and for new ones, as with CalDAV. All of them are off.

`calendar/googleServer.ts` (`GoogleServer`) dresses the account as a calendar server and turns Google's JSON into the text of an event or
a task and back. So the comparison of both sides, the question about deleted ones, the guard when much is missing, the question about guests and
Undo are the ones described above, and not a second set.

- **Events.** `events.list` with a sync token. When Google has forgotten it (410), everything is read once more. A change is a `PATCH`
  with only the fields that differ, and with `If-Match`, right after a look at the version. A new event has the id of its record
  without its hyphens, so a lost answer does not make two. Pop-up reminders come in as alarms, and those by mail do not.
  An alarm that is chosen in Solum becomes a pop-up reminder of the event itself. The ones by mail stay, and those of the calendar are not used for this event from then on. Google takes none after the beginning, and five at most.
- **Only read:** birthdays, focus time and the like, events of somebody else that guests may not change, and one time of a row to which only that time was shown.
- **Events that repeat** are changed and deleted with the question described [above](#events-that-repeat-or-have-guests). At Google, a row and each time of it that is another one are events of their own, so one change can
  take several requests (`googleRows.ts` works out which):
  - *only this one*: a `PATCH` of that instance, which is looked up by `originalStartTime`. One that is taken out gets the status `cancelled`.
  - *all of them*: the row first, and then each time of it that is not as it should be. Google does not say what becomes of those when the row moves, so Solum looks, and makes each once more where it has to.
  - *this one and all that follow*: a new row with everything that Google has of the old one, such as the guests and the color, then `UNTIL` in the old one, and what is left behind it is cancelled.
    A row with a meeting link, a file or anything else that Solum does not know how to copy is not split, and the event says so. *Only this one* and *all of them* work there.
  - Each request has the `If-Match` of its own event. When a pass is cut off in the middle, the next one knows by both texts how far it got and finishes it, unless somebody has changed something else there meanwhile. What Google refuses
    in the middle is put back. A change with guests that has begun is finished later than two minutes, but not when somebody was invited meanwhile.
- **Guests.** A change after the yes of the user goes out with `sendUpdates=all`. All others have `none`.
- **Undo of a deletion** sets the cancelled event to `confirmed` again. When Google does not have it any more and it had guests, it is not made anew.
- **Tasks.** Each pass reads the whole list, because Google Tasks has no sync token. It keeps only the day of a due date and no priority.
  Solum keeps the time, the priority and an alarm itself (`calendar_google_tasks`), until the day changes there. Google Tasks has no alarms, so such a one rings only in Solum, and only when Solum tells of that list. Google gives a new task
  its id. When that answer is lost, Solum looks for a new task with the same words before it sends one again. Google's documents do not say
  that Tasks looks at `If-Match`, so Solum reads the task right before a change. Between these two there is a short gap.
- **Not there:** repeating tasks (the API does not say that they repeat), tasks from Docs and Chat, subtasks as subtasks.

It was built from the documents of Calendar v3 and Tasks v1 and tested against a stand-in (`googleWorkspace.testServer.ts`), never with a real
account. Only read, and not in the documents in so many words: what becomes of the other times of a row when it moves or ends (the stand-in does it both ways), that a cancelled instance can be set to `confirmed` again, and that
the row of a deleted event comes back like a single one.

## When it runs

Every 15 minutes, and by hand with **Read now**. An account with `sync-collection` (RFC 6578) says what has changed, and for others
the ETags are compared. Each file is one step in the database together with its ETag, so after a stop Solum goes on where it was. As an
ETag can be wrong, and the window moves on, what is in the window is read again after a week. While Solum is [incognito](incognito.md), it reads calendars only by hand.

When a server fails, nothing changes here, and Solum waits 5, 10, 20 … minutes, at most 6 hours, or as long as `Retry-After` says. After a
wrong password it waits for the user, because more tries could lock the account. An answer that is cut off, is no XML,
has a document type, or is a list without the calendar itself counts as a failure and not as an empty calendar.

A wrong password is behind the bell at once, and a server that fails for two hours is then. Until it works again, One DB says when the
calendar was read last, and so do its events where a model, an agent or a paired device gets them (see 3.5.1 of the
[blueprint](blueprint.md)).

| Table | What it has | Export |
| --- | --- | --- |
| `calendar_accounts`, `calendars` | host, name at the server, which are chosen, how the last run went | without addresses, tokens and the name of the file with the password |
| `calendar_files` | ETags, when to read again, and up to five titles and days of events that could not be read | stays behind |
| `calendar_events` | which event is which record, and digests of the fields | which event is which record |
| `calendar_writes` | what the user has allowed for each calendar | all but the count of missing events |
| `calendar_event_writes` | what is still to go to a calendar, and answers about deleted events | stays behind |
| `calendar_event_facts` | how many guests an event names, and whether Solum understands all of it | stays behind |
| `calendar_changes` | what a person has changed in events that repeat or have guests, with the file before and after, for a day | stays behind |
| `calendar_task_lists` | name, what the user has allowed, the mark of the server | without addresses and marks |
| `calendar_task_places` | which list the new tasks of a project or a view go to | all |
| `calendar_tasks` | which task is which record, ETags, digests of the fields, and answers about deleted ones | which task is which record |

All of them are in a backup. The password folder goes with the workspace when Solum is removed.

## Reading a subscription

An address that ends in `.ics` gives the whole calendar each time, from its first day on. `packages/core/src/calendar/feed.ts` reads it while it comes, event
by event, and holds one line and one event at a time beside what it keeps (#732).

- **What is over is passed over** and counts for nothing: an event that ended before the window, and a row whose end (`UNTIL`, or a `COUNT` that cannot reach
  so far) is before it. When that is not certain, the event is kept, and `recurrence.ts` decides once all of it is there. So a row from 2015 is
  right this week, with its exceptions, wherever in the file they are. Of rows that are over, up to 5,000 are remembered without their words, because one
  of their dates can have been moved to next week. `VTIMEZONE` is not needed, so its place does not matter.
- **One damaged event or line costs that event.** A line without a colon, a missing `END:VEVENT`, a date that does not exist: the others come in. Guests, files and
  other properties that Solum does not use are not looked at. While an event without a readable UID is among the damaged ones, nothing that is missing counts as deleted.
- **When it is refused**, the panel says why, in words of its own, and what was read before stays: more than 5,000 events that count, more than 20 million
  letters in them, a file over 100 MB, one that takes longer than three minutes, one that stops in the middle, or no calendar at all, such as a page that asks for a sign-in. That
  one is seen at its first line.
- The addresses are checked as before, for each redirect. Of an answer that is no success, only the status is looked at.

## The parser

`packages/core/src/calendar/ics.ts` has the rules for one event, for both ways of reading. `parseIcs` parses a whole text (RFC 5545), which is a file of a CalDAV
account. It is strict, because such a file may be written back:

- **Line unfolding** (RFC 5545 §3.1): a CRLF or LF line break followed by a space or tab continues the previous line.
- **Properties and parameters**: quoted parameter values that contain `:` or `;` are kept whole. Text values unescape
  `\n`, `\,`, `\;` and `\\`.
- **Times**: `DTSTART` / `DTEND` as UTC (`…Z`), local time (`TZID=…`, with the zone id kept as written) or date-only
  (`VALUE=DATE`) for all-day events. `RECURRENCE-ID` is read the same way. A nested `VALARM`'s properties are not
  mixed into the event. A date must exist on the calendar (no 30 February), `VALUE` must agree with the written value
  (`VALUE=DATE` date-only, `VALUE=DATE-TIME` with a time; another `VALUE` is refused), and a `TZID` is refused on a
  date or on a UTC value.
- **Fields kept**: UID (exactly as written — no trim, no shortening; leading/trailing spaces and case are part of the
  identity; over 1000 characters or blank is malformed), summary, description, location, URL, start, end, all-day,
  duration (as written when there is no `DTEND`), RRULE (kept whole up to 4096 characters — never shortened; over
  the limit or without a leading `FREQ=` skips the event), recurrence id, recurrence range
  (`RANGE=THISANDFUTURE` recorded), EXDATE and RDATE, status, sequence, organizer,
  attendees, transparency. The calendar name comes from `X-WR-CALNAME`.
- **Event rules**: properties that may appear once (UID, SUMMARY, DESCRIPTION, LOCATION, URL, DTSTART, DTEND, DURATION,
  RRULE, RECURRENCE-ID, SEQUENCE, STATUS, ORGANIZER, TRANSP) are refused when repeated; a bare, empty or duplicated
  parameter on any event property makes the event malformed; `DTEND` and `DURATION` cannot both be present; `DTEND`
  must have the same kind as `DTSTART` and must be strictly later in the same zone (`DUE` of a task can be the same time); `DURATION` must be a strictly
  positive RFC 5545 duration (no `P`, `PT`, `P0D`, `PT0S`, `P1DT`, sign) and an all-day (`DATE`) start accepts only a
  day or week duration; `RECURRENCE-ID` must parse, match the kind of `DTSTART`, belong to an event with a UID, and its
  `RANGE`, if given, must be `THISANDFUTURE`; `SEQUENCE` must be an integer from 0 to 2147483647.
- **Limits and errors**: text up to 5 MB; at most 5000 VEVENT starts (every `BEGIN:VEVENT` counts); long text fields
  are shortened (summary 2000, description 20 000, location 1000, URL 2000 characters). Structure is strict: the text
  must hold exactly one `VCALENDAR` with matching `BEGIN`/`END` pairs, a `VEVENT` must sit directly inside `VCALENDAR`
  (no nested events), only `VALARM` may sit inside a `VEVENT`, and properties must be inside a component — a broken
  structure throws `IcsParseError` instead of emitting partial events. A VEVENT with malformed fields is skipped and
  counted in `skippedEvents`, so one bad entry does not drop the whole file; a `VTODO` is read
  in the same way and counted in `skippedTodos`; other components (`VTIMEZONE`, `X-…`) are ignored.

## Calendar and Reminders of this Mac

Connections → Calendars → Add a calendar → **Calendar and Reminders on this Mac**, or **Choose calendars** and **Choose lists** on the two
cards under Apple device connections. The option is there only in the Mac app. **It was not tried on a real Mac yet**: every test runs a
made-up program. How macOS is asked, and why that way, is in [apple-connections.md](apple-connections.md#calendar-and-reminders).

It is one more source beside CalDAV, Google and subscriptions (`packages/core/src/calendar/macServer.ts`), so what this page says of them holds
here: nothing is chosen at first, the window is 90 days back and 180 ahead, it is read every 15 minutes and with **Read now**, nothing comes in by
itself while Solum is incognito, what is gone there goes to the trash, and what the user has changed here stays until that very thing changes there.

- **Events that repeat** come as their times in the window, as macOS works them out. So a date that was moved or cancelled is right without
  Solum knowing the rule. They are only read, and so is what has guests or an organizer.
- **Whole days** are counted on the clock of the Mac that gives them, and are stored as days.
- **Tasks**: title, notes, due day or time, done, priority, alarms at a time, and how they repeat. One that repeats is only read. An alarm at a
  place, a flag, a tag, a subtask and a picture stay in Reminders.
- **Writing** is the same switch for each calendar and list as elsewhere, and off at first. An event that does not repeat and has no guests can get
  another title, time, place, notes or alarms, and a task can be finished, moved, renamed and so on. Only what differs is sent. The item is read once
  more right before, and it is not touched when it has changed since. Deleting asks each time.
- **Nothing new is made there.** EventKit gives a new item an id of its own. When the answer is lost, nobody would know which one it was, and it would be there twice.
- **Birthdays and subscriptions** say what they are and can only be read.
- **Twice**: a calendar of iCloud or Google is often in the Calendar app too. When one with the same name and from the same kind of account is read by
  another connection, the card says that it looks like the same one, and once both have brought the same event, that it is. Solum merges nothing
  and switches nothing off: that is the choice of the user.
- **Another id**: macOS can give a calendar another id when it reads an account anew, and another Mac has other ids too. Then nothing goes to the
  trash, the card says that the calendar is not there, and **Look for new calendars** finds it again. Its name is not enough for that, because "Home" in
  "iCloud" is there for everybody: Solum asks macOS which of the events or tasks it knows are in the new one (up to 500), and takes it for the same one when
  that is at least half. Events with guests do not count, because they are in the calendar of each guest. Otherwise, such as with another Apple ID or after a
  restore on the Mac of somebody else, and also when the old one was empty, it is a new calendar: not chosen, not read and not written to.
- **Much is missing at once**: as [for tasks](#task-lists), and here also for a calendar that is only read, because macOS can have
  one with nothing in it for a moment. The card asks whether to keep the events or to move them to the trash. As there, a few go without a question.
- **Without the permission**, or without an answer, everything stays as it was, and the card says why.
- **Removing** it forgets the choice. The permission stays with macOS. The choice is in no export with its id and in no sync. After a restore it is off, like every calendar.

## What is not here yet

- Which view of One DB goes with which calendar cannot be chosen.
- New events and tasks cannot be put into Calendar and Reminders of this Mac, see [Calendar and Reminders of this Mac](#calendar-and-reminders-of-this-mac).
- `VTIMEZONE` is not read. A zone with a name that Solum does not know is "not understood".
- Tasks (#144): Microsoft To Do. iCloud does not give Reminders over CalDAV any more once they are upgraded on an iPhone. On a Mac
  they come in over the Reminders app, and elsewhere use a list of Fastmail, Nextcloud or another server.
  Subtasks and tags stay at the server.
- No real server has been tried. The tests have a stand-in on this computer that answers as the RFCs say.
