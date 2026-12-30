# Calendar integration

Issue #143. The goal is two-way sync between One DB records with dates and the calendars the person already uses: Apple,
Google, CalDAV and ICS subscriptions. This page describes what exists today: Solum **reads** ICS subscriptions and CalDAV
accounts. It has no code that could change something in a calendar.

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
  days ahead, at most 400 of one row, and the window moves on by itself. A calendar brings at most 10,000 records.
- **Repeating.** `DAILY`, `WEEKLY`, `MONTHLY` and `YEARLY` with `INTERVAL`, `COUNT`, `UNTIL`, `BYDAY`, `BYMONTHDAY`, `BYMONTH`,
  `BYSETPOS` and `WKST`, with `RDATE`, `EXDATE` and moved or cancelled single ones. A record stands for one day of the row, so
  it stays the same one when the time of the row changes.
- **Not understood**: another rule, `THISANDFUTURE`, an unknown zone, a damaged event. Nothing is guessed. Of such a row only the
  first date comes in, what was here stays, and the panel says how many there are.
- **Exclusion rules.** The keywords and the apps or sites for notifications count. When one is in the title or the place, the event
  stays out. When it is only in the notes, the event comes in without them, because many invitations to a call have a "passcode".
- It is data. No job, model or agent starts because of an event.

**Guests, alarms and other properties** are not stored. Nothing is written back, so nothing at the server is lost.

## Changes and deletions

- Solum keeps a digest of each field as it came last. A change of the user stays until that very field changes in the
  calendar. Then the calendar counts, and the history of the record has what the user wrote. It can be brought back there.
- What is deleted or cancelled in the calendar goes to the trash, by "calendar". When it comes back there, the same record comes back.
- What the user deletes in Solum does not come in again, and the calendar is not told.
- A feed drops what is over, so an event in the past that is missing in a feed stays.
- An event that is moved to another calendar is a new record there.
- **Removing** a calendar asks whether its records stay or go to the trash. When the same event is connected again later, a
  record that stayed is used again.

## When it runs

Every 15 minutes, and by hand with **Read now**. An account with `sync-collection` (RFC 6578) says what has changed, and for others
the ETags are compared. Each file is one step in the database together with its ETag, so after a stop Solum goes on where it was. As an
ETag can be wrong, and the window moves on, what is in the window is read again after a week. While Solum is [incognito](incognito.md), it reads calendars only by hand.

When a server fails, nothing changes here, and Solum waits 5, 10, 20 … minutes, at most 6 hours, or as long as `Retry-After` says. After a
wrong password it waits for the user, because more tries could lock the account. An answer that is cut off, is no XML,
has a document type, or is a list without the calendar itself counts as a failure and not as an empty calendar.

| Table | What it has | Export |
| --- | --- | --- |
| `calendar_accounts`, `calendars` | host, name at the server, which are chosen, how the last run went | without addresses, tokens and the name of the file with the password |
| `calendar_files` | ETags and when to read again | stays behind |
| `calendar_events` | which event is which record, and digests of the fields | which event is which record |

All of them are in a backup. The password folder goes with the workspace when Solum is removed.

## The parser

`packages/core/src/calendar/ics.ts` parses an ICS subscription text (RFC 5545) into its events:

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
  must have the same kind as `DTSTART` and must be strictly later in the same zone; `DURATION` must be a strictly
  positive RFC 5545 duration (no `P`, `PT`, `P0D`, `PT0S`, `P1DT`, sign) and an all-day (`DATE`) start accepts only a
  day or week duration; `RECURRENCE-ID` must parse, match the kind of `DTSTART`, belong to an event with a UID, and its
  `RANGE`, if given, must be `THISANDFUTURE`; `SEQUENCE` must be an integer from 0 to 2147483647.
- **Limits and errors**: text up to 5 MB; at most 5000 VEVENT starts (every `BEGIN:VEVENT` counts); long text fields
  are shortened (summary 2000, description 20 000, location 1000, URL 2000 characters). Structure is strict: the text
  must hold exactly one `VCALENDAR` with matching `BEGIN`/`END` pairs, a `VEVENT` must sit directly inside `VCALENDAR`
  (no nested events), only `VALARM` may sit inside a `VEVENT`, and properties must be inside a component — a broken
  structure throws `IcsParseError` instead of emitting partial events. A VEVENT with malformed fields is skipped and
  counted in `skippedEvents`, so one bad entry does not drop the whole feed; other components (`VTODO`, `VTIMEZONE`,
  `X-…`) are ignored.

## What is not here yet

- Writing back to a calendar, and with it the rule that the newest edit wins on both sides.
- Google Calendar and Apple's EventKit. Both can be read by the address or by CalDAV where their service has one.
- `VTIMEZONE` is not read. A zone with a name that Solum does not know is "not understood".
- Tasks (`VTODO`, #144) are parsed and not taken in.
- No real server has been tried. The tests have a stand-in on this computer that answers as the RFCs say.
