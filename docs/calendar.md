# Calendar integration

Issue #143. Two-way sync between One DB records with dates and the calendars the person already uses: Apple, Google,
CalDAV and read-only ICS subscriptions. This page describes what exists today.

## Read-only ICS feeds (first slice)

`packages/core/src/calendar/ics.ts` parses an ICS subscription text (RFC 5545) into its events:

- **Line unfolding** (RFC 5545 §3.1): a CRLF or LF line break followed by a space or tab continues the previous line.
- **Properties and parameters**: quoted parameter values that contain `:` or `;` are kept whole. Text values unescape
  `\n`, `\,`, `\;` and `\\`.
- **Times**: `DTSTART` / `DTEND` as UTC (`…Z`), local time (`TZID=…`, with the zone id kept as written) or date-only
  (`VALUE=DATE`) for all-day events. `RECURRENCE-ID` is read the same way. A nested `VALARM`'s properties are not
  mixed into the event.
- **Fields kept**: UID, summary, description, location, URL, start, end, all-day, duration (as written when there is
  no `DTEND`), RRULE (as written), recurrence id, status, sequence, organizer, attendees, transparency. The calendar
  name comes from `X-WR-CALNAME`.
- **Limits**: text up to 5 MB; at most 5000 events; long fields are shortened (summary 2000, description 20 000,
  location 1000, URL 2000 characters). Text that is not a calendar throws `IcsParseError`. An event without a usable
  `DTSTART` is skipped and counted in `skippedEvents`, so one bad entry does not drop the whole feed.

### What this slice does not do yet

- It does not fetch a subscription URL or store events in One DB.
- It does not expand recurring events (`RRULE`), and it does not convert a `TZID` wall time to UTC (no `VTIMEZONE`
  arithmetic); the caller has both the wall time and the zone id.
- There is no CalDAV, Google Calendar or Apple EventKit provider, no conflict rule, and no Settings screen yet. Those
  are the following slices of #143.
