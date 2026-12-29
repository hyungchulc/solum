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
  mixed into the event. A date must exist on the calendar (no 30 February), `VALUE` must agree with the written value
  (`VALUE=DATE` date-only, `VALUE=DATE-TIME` with a time; another `VALUE` is refused), and a `TZID` is refused on a
  date or on a UTC value.
- **Fields kept**: UID (exactly as written — no trim, no shortening; leading/trailing spaces and case are part of the
  identity; over 1000 characters or blank is malformed), summary, description, location, URL, start, end, all-day,
  duration (as written when there is no `DTEND`), RRULE (kept whole up to 4096 characters — never shortened; over
  the limit or without a leading `FREQ=` skips the event), recurrence id, recurrence range
  (`RANGE=THISANDFUTURE` recorded; occurrences are not expanded so it is not applied), status, sequence, organizer,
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

### What this slice does not do yet

- It does not fetch a subscription URL or store events in One DB.
- It does not expand recurring events (`RRULE`), and it does not convert a `TZID` wall time to UTC (no `VTIMEZONE`
  arithmetic); the caller has both the wall time and the zone id.
- There is no CalDAV, Google Calendar or Apple EventKit provider, no conflict rule, and no Settings screen yet. Those
  are the following slices of #143.
