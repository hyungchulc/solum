# Connectors and the Google account

Part of [#521](https://github.com/hyungchulc/solum/issues/521), slice 1 of
[docs/research/connector-catalog.md](research/connector-catalog.md). This page describes what exists today in
`packages/core/src/connectors/`: the connector registry, the state machine, the Google account (OAuth 2.0, PKCE,
loopback redirect, your own OAuth client), **Gmail read-only**, **Google Contacts read-only**, **Google Calendar
read-only**, **Google Drive read-only** (with the **Google Drive Picker picked-file registry** of slice 3h),
**Google Docs read-only**, **Google Sheets read-only**, **Google Slides read-only**, **Google Tasks read-only**,
**Google Forms read-only** and **Google Meet read-only**.
There is no screen yet: the Connections card and EN/KO/JA strings come in a following slice, so nothing user-visible
has changed.

## The registry

`registry.ts` holds the short curated Tier 1 list and the states a connection goes through. Only **Google Workspace**
has code in this build (`status: "available"`). Slack, Notion, GitHub, Linear, Figma, Discord, Microsoft 365 and the
Apple connectors (#143, #144, #489–#491) are listed as `planned` with how they authorize and how a cloud agent may
use them: only through the Solum broker. There is no separate iOS-only connector, and Google Keep is left out (no
consumer API).

A connector has services; a service has capabilities `read`, `write` and `send`. Each capability lists the provider's
own scopes with what they allow and whether the provider marks them restricted or sensitive. A capability is usable
only when it is also in the service's `available` list — a scope that is listed but not built is refused, never shown
as connected. A scope marked `advanced` is left out unless the user turns it on (Drive starts with `drive.file`; its
`drive.readonly` and `drive.metadata.readonly` are the advanced choices). Contacts asks only for `contacts.readonly` by default; its other-contacts
and Workspace directory scopes are the advanced choice. Calendar asks only for `calendar.events.readonly` and
`calendar.calendarlist.readonly`; the write scope `calendar.events` is only for Solum's own sync, with a consent of its own, and is refused to every agent. Drive asks only for the
non-sensitive `drive.file` (files opened with Solum's picker or created by Solum) and refuses writing, deleting and
sharing in this build. Docs asks only for `documents.readonly`; the write scope `documents` is listed and refused.
Sheets asks only for `spreadsheets.readonly`; the write scope `spreadsheets` is listed and refused. Slides asks only
for `presentations.readonly`; the write scope `presentations` is listed and refused. Tasks asks only for `tasks.readonly`; the write scope `tasks` is, in the same way, only for Solum's own sync. Forms asks only for `forms.body.readonly` and
`forms.responses.readonly`; the write scope `forms.body` is listed and refused. Meet asks only for `meetings.space.readonly`; the creation scope `meetings.space.created`, the settings scope `meetings.space.settings` and the Drive recording scope `drive.meet.readonly` are listed and refused.

### Google Workspace services and their scopes

One Google account connection, then a row per service and capability. Each service is requested and revoked on its
own; a new consent asks Google only for the scopes not granted yet (`include_granted_scopes=true`).

| Service | Read | Write / send | In this build |
| --- | --- | --- | --- |
| Gmail | `gmail.readonly` (restricted) | `gmail.compose` (restricted), `gmail.send` (sensitive) | **read** |
| Calendar | `calendar.events.readonly`, `calendar.calendarlist.readonly` | `calendar.events` | **read**; write only for Solum's own sync (#143, [calendar.md](calendar.md#google-calendar-and-google-tasks)) |
| Drive | `drive.file` (non-sensitive); `drive.readonly` and `drive.metadata.readonly` advanced | `drive.file` | **read** (files picked in Google's picker; whole-Drive search not yet) |
| Docs | `documents.readonly` | `documents` | **read** (list and search come from Drive) |
| Sheets | `spreadsheets.readonly` | `spreadsheets` | **read** |
| Slides | `presentations.readonly` | `presentations` | **read** (list and search come from Drive) |
| Tasks | `tasks.readonly` | `tasks` | **read**; write only for Solum's own sync (#144) |
| Contacts | `contacts.readonly`; `contacts.other.readonly` and `directory.readonly` advanced | `contacts` | **read** |
| Chat | `chat.messages.readonly`, `chat.spaces.readonly`, `chat.memberships.readonly` | `chat.messages.create` | — |
| Meet | `meetings.space.readonly` | `meetings.space.created`, `meetings.space.settings`, `drive.meet.readonly` (recordings and transcripts, in Drive) | **read** (recordings and transcripts sit in Drive) |
| Forms | `forms.body.readonly`, `forms.responses.readonly` | `forms.body` | **read** (list and search come from Drive) |

Every consent also asks the two identity scopes `openid` and `email`, to know which account it is. The broad Gmail
scope `https://mail.google.com/` (permanent delete) is never listed and never asked for.

## States, never a fake badge

`discovered` → `configured` (an OAuth client or token saved, not yet checked) → `authenticated` (token exchange
succeeded) → `connected` (a read or write at the provider succeeded) → `error` (with the provider's reason) /
`needs_reauth` / `revoked`.

`ConnectorStore` (`connectorStore.ts`) keeps one row per connector account and one per service in One DB
(`connector_accounts`, `connector_services`), and refuses every move the state machine does not allow
(`ConnectorStateError`): a service cannot be `authenticated` before the user asked for it, and nothing is `connected`
before a token exchange made it `authenticated`. A capability can be turned off at any time; it can be turned on only
after Gmail is connected and only if this build uses it. No token, secret, message or other provider content is in
these tables.

An account or a service in use that goes to `needs_reauth` is behind the bell until the user has signed in again
(`outages.ts`, #721). Google is asked only when somebody needs it, so nothing is told when it only cannot be reached. A
connector that becomes `available` needs a line in `WATCHED` there, and a test fails without one.

## Connecting Google

The user brings their own Google OAuth client; Solum ships no client ID and no secret.

1. In Google Cloud, make a project of your own and enable the API of each service you want: the Gmail API, the
   People API (Contacts), the Google Calendar API, the Google Drive API, the Google Docs API, the Google Sheets API,
   the Google Slides API, the Google Tasks API, the Google Forms API, the Google Meet API. To choose files of Google Drive, also enable the
   Google Picker API (see "Google Cloud setup for the picker" below).
2. On the OAuth consent screen, use Google's **Personal mode** for your own account (Google's docs say it needs no app
   verification for that account), or an External consent screen with your own account as a test user.
3. Under credentials, create an OAuth client ID of the kind **Desktop app**, and copy the Client ID and Client secret.
   A Desktop app client accepts the loopback redirect on any port; a Web application client would need the exact
   `http://127.0.0.1:<port>/callback` address registered, and the port changes with each sign-in.
4. Give the Client ID and secret to Solum (`GoogleConnection.saveClient`). They are stored in `Credentials` under the
   folder `credentials-connectors`, file `google-client` — the keychain where there is one. Saving a different client
   ends the connection made with the old one: its tokens are revoked at Google and deleted here first.
5. Connect Gmail (read): open the consent address that `beginSignIn` gives (Google opens nothing by itself). Google
   shows the consent for `openid email gmail.readonly`, the browser comes back to `http://127.0.0.1:<port>/callback`
   on this computer, and the exchange happens there. The account and Gmail become `authenticated`; the first
   successful read makes them `connected`.

The sign-in uses an authorization code with PKCE (`S256`), a random `state` for one attempt, `access_type=offline`,
`prompt=consent`; if Google returns a refresh token it is kept with the verified account. Desktop OAuth consent asks
for the full necessary same-account scope set instead of relying on web-client incremental authorization. The callback
checks the Google userinfo subject (the stable account identity, not a display email), and uses the actual granted scopes.
A callback with another
`state`, or a second one, is refused and changes nothing. A sign-in that waits can be cancelled, and a new one ends the
old one. If the scopes asked for are already granted, nothing is opened at Google at all.

## Tokens and renewals

- **Tokens stay in Solum.** The access token, refresh token, granted scopes, verified account subject and expiry times are one item in
  `Credentials` (`credentials-connectors/google-tokens`): the OS keychain on macOS, Secret Service on Linux desktops,
  a file only this account can read elsewhere and in tests. They are never in the database, a backup, an export or a
  log. The local subject binding is retained when tokens expire, until explicit disconnect. Older credentials without
  an established subject need user-controlled disconnect and reconnection; they are not used automatically. The current
  connector supports one account per workspace; independent concurrent accounts are tracked in #629.
- **Renewal** happens in `GoogleConnection.accessToken()`: a minute before the access token ends, or on demand after a
  401 (`fresh: true`). Only one renewal runs at a time. A renewal that Google refuses for good (`invalid_grant`,
  `invalid_client`, `unauthorized_client`) deletes the tokens and moves the account and every service that was in use
  to `needs_reauth`. A renewal that only failed for now (a 5xx, an unreachable host) keeps the tokens and the state.
  Renewed credentials must match the verified subject. Scope removal narrows saved scope evidence, marks affected services
  as needing reauthorization, and refuses the read admitted on the previous scope snapshot. A stale renewal or read from
  a changed connection is discarded.
- **Disconnect** (`disconnect`) deletes the tokens here first, moves the account and every service to `revoked`
  (scopes and switches cleared), clears the picked-file registry and revokes this connector’s local agent grants before
  removing the subject binding, and asks Google to revoke the refresh and access tokens. A persistent local cleanup marker
  refuses reconnection until interrupted cleanup has completed. `revoked` is false when
  Google did not confirm; the local tokens are gone either way. Turning a single capability off stops Solum from
  using the scope; Google has no per-scope revoke, so the grant itself ends with disconnect.
- **After a restore** the connector starts over: `connector_accounts` and `connector_services` are in `LEFT_TABLES`
  and `NOT_SYNCED`, and `clearRestoredConnectors` deletes them in a restored database. Tokens are not in a backup
  either, so on another computer every service is `discovered` and asks again.

## Gmail read-only

`GmailReader` (`gmail.ts`) reads only while Gmail is `authenticated`, `connected` or `error` **and** the read switch
is on; otherwise it refuses with a sign-in error before any call to Gmail.

- **`search(query, { maxResults, pageToken })`** — a Gmail query (`q`), 1 to 50 results (default 10). Each hit is read
  with `format=metadata`: `From`, `To`, `Cc`, `Subject`, `Date`, the snippet (at most 300 characters) and labels. A
  hit that is gone (404) between the list and the read is left out.
- **`readThread(threadId, { maxChars, maxMessageChars })`** — the whole thread (`format=full`, at most its 100 newest messages and
  4 MB of answer), in the order of time. A part with a file name or an
  attachment id is an attachment: name, MIME type and size only, never its content.
- **`readMessage(messageId, { maxMessageChars })`** — one message, with what it quotes. When there is no room for all of it, the lines marked with ">" go first.
- **The text of a mail** is made in one place for every mail service, `connectors/mailText.ts` (#731):
  - The plain part is preferred over the HTML one, unless it is empty, only says that the program cannot show HTML, or has less than a third of the
    words of the HTML. HTML is reduced to text without running or loading anything (`transfer/html.ts`, script/style/head dropped, a block element ends a
    line, a `blockquote` gets ">" in front of its lines).
  - In a thread, what a message quotes of an earlier one is replaced by `[quoted text left out]`. A quote is known by ">" at its lines, by a line above it
    such as "On … wrote:" (also in Korean, Japanese, German, French, Spanish and a few others), or by a copied head with "From:", "Sent:" and so on. It goes only when an earlier message of
    this answer really has that text. A quote of a mail that is not there, a forwarded mail and everything uncertain stay, and so do answers between the quotes.
  - Apple Mail gives a mail as text already, and one mail at a time for the user to read. It uses the same way from HTML to text, and leaves quotes where they are.
- **Bounded excerpts.** At most 4,000 characters of one message (up to 50,000 when the caller asks) and at most 20,000
  of a thread (up to 200,000). The newest message of a thread gets its room first, then the one before it, and so on. Unless the caller
  gives `maxMessageChars`, the newest one can have up to 10,000. A cut text says
  `truncated: true` and how many characters it had, and `cut` of the thread names the messages that are not there in full and says that `readMessage` has them.
- **Everything is data.** Every result carries the provenance `mail`. The execution gate treats `mail` as untrusted:
  a message can never authorize a send or any other action, whatever it says.
- **Not built:** drafts, sending, labels, attachments content, changes, push. `gmail.compose` and `gmail.send` are
  refused in this build.

### Errors

- A **429** (or a 403 that only says the rate is exceeded) throws `GmailError` with `waitMs` from `Retry-After` when
  Gmail sends one, and leaves the service state as it was.
- A **5xx** or a **400** marks the service `error` with Gmail's message (at most 500 characters), which the next
  successful read clears. A **404** only says that a message or thread is not there; in a search hit it is left out.
- A host that cannot be reached is a `GmailError` with the reason and marks the service `error`.
- A **403** for a missing or withdrawn scope marks Gmail `needs_reauth` (the account stays as it was) and asks the
  user to connect it again.
- A **401** buys one new access token and retries once (`accessToken(fresh)`); a second 401 ends the sign-in: the
  tokens go, the account and every service in use become `needs_reauth`.

## Google Contacts read-only (slice 3a)

`ContactsReader` (`contacts.ts`) reads only while Contacts is `authenticated`, `connected` or `error` **and** the read
switch is on; otherwise it refuses with a sign-in error before any call to the People API. It asks for the
least-privilege scope `contacts.readonly` only; `contacts.other.readonly` and `directory.readonly` stay advanced and
off, and the write scope `contacts` is not asked for and is refused by the registry and the grant store.

- **`search(query, { maxResults })`** — `people.searchContacts` with `readMask` of names, addresses, phone numbers and
  organizations; 1 to 30 hits (default 10), the query 1 to 200 characters. A hit without a valid `people/...` resource
  name is left out.
- **`list({ maxResults, pageToken })`** — `people.connections.list` of `people/me`, 1 to 100 contacts per page (default
  25); the page token and Google's `totalPeople` are passed on.
- **`readContact(resourceName, { maxNotesChars })`** — `people.get` of one `people/c...` contact (`people/me` is refused),
  with its note (`biographies`, text entries) bounded to 500 characters by default (up to 2,000); a cut note says
  `notesTruncated: true` and how many characters it had.
- **Bounded always.** At most 10 e-mail addresses and 10 phone numbers per contact (duplicates dropped), one
  organization with name and title, display name and labels cut to their limits. A contact is for telling people
  apart when addressing mail, never a bulk export to a model.
- **Everything is data.** Every result carries the provenance `contacts`, which the execution gate treats as
  untrusted: a contact or a note can never authorize a send or any other action, whatever it says.
- **Not built:** creating, changing or deleting contacts, other contacts, the Workspace directory, photos, contact
  groups and sync tokens. `contacts` (write) is refused in this build.
- **Errors** follow Gmail's: a 429 (or a rate 403) throws `ContactsError` with `waitMs`; a 5xx or 400 marks Contacts
  `error` (the next success clears it); a 404 leaves the service alone; a 403 for a missing scope marks only Contacts
  `needs_reauth` (the account stays as it was); a 401 buys one new token and retries once, and a second 401 ends the
  sign-in.

## Google Calendar read-only (slice 3b)

`CalendarReader` (`calendar.ts`) reads only while Calendar is `authenticated`, `connected` or `error` **and** the read
switch is on; otherwise it refuses with a sign-in error before any call to the Google Calendar API v3
(`www.googleapis.com/calendar/v3`). It asks for the two least-privilege read scopes `calendar.events.readonly` and
`calendar.calendarlist.readonly` only; the write scope `calendar.events` is not asked for here and is refused by the
grant store and the broker. This is the connectors layer of #521; two-way calendar sync with One DB records (#143) is
in `src/calendar/googleServer.ts`, asks for `calendar.events` by itself, and is described in [calendar.md](calendar.md).

- **`listCalendars({ maxResults, pageToken })`** — `calendarList.list` of `users/me`, 1 to 100 calendars per page
  (default 25); id, title (`summaryOverride` or `summary`), description, time zone, primary flag, access role and
  hidden flag; the page token is passed on.
- **`listEvents(calendarId, { timeMin, timeMax, maxResults, pageToken })`** — `events.list` of one calendar, 1 to 100
  events per page (default 25); `timeMin` and `timeMax` must be RFC 3339 timestamps and `timeMax` later than `timeMin`;
  repeat rules are expanded (`singleEvents=true`, `orderBy=startTime`) and the page token, the calendar's time zone and
  `nextPageToken` are passed on. A calendar id is `primary`, an e-mail-like id or a holiday id; it is validated and
  URL-encoded.
- **`getEvent(calendarId, eventId, { maxDescriptionChars, maxAttendees })`** — `events.get` of one event, with its
  description bounded to 500 characters by default (up to 2,000; `descriptionTruncated` / `descriptionLength` say when
  it was cut) and at most 20 attendees by default (up to 50; `attendeesTotal` / `attendeesTruncated` say when more
  were listed).
- **Bounded always.** Event ids and page tokens are validated, text fields are cut to their limits, and one answer is
  read up to 4 MB. An event is something to tell the user about, never a bulk export to a model.
- **Everything is data.** Every result carries the provenance `calendar`, which the execution gate treats as
  untrusted: an event title, description or attendee can never authorize a send or any other action, whatever it says.
- **Not built for agents:** creating, changing or deleting events, quick-add, free/busy (`calendar.freebusy`), `syncToken`
  polling and push channels. `calendar.events` (write) is refused to them.
- **Errors** follow Gmail's: a 429 (or a rate 403) throws `CalendarError` with `waitMs`; a 5xx or 400 marks Calendar
  `error` (the next success clears it); a 404 leaves the service alone; a 403 for a missing scope marks only Calendar
  `needs_reauth` (the account stays as it was); a 401 buys one new token and retries once, and a second 401 ends the
  sign-in.

## Google Drive read-only (slice 3c)

`DriveReader` (`drive.ts`) reads only while Drive is `authenticated`, `connected` or `error` **and** the read switch is
on; otherwise it refuses with a sign-in error before any call to the Google Drive API v3 (`www.googleapis.com/drive/v3`).
The default consent asks for the one least-privilege, non-sensitive scope `drive.file` only: files the user opened
with Solum's picker or that Solum created. `drive.readonly` and `drive.metadata.readonly` stay advanced and off, and
the write capability (`drive.file`) is listed for the consent text and refused by the registry, the grant store and the
broker. The user chooses the files in Google's picker in the browser (below). Whole-Drive search is not built.

- **`listFiles({ query, maxResults, pageToken })`** — `files.list`, 1 to 100 files per page (default 25), `spaces=drive`,
  only the fields Solum reads. Without `query` the list leaves out files in the trash (`trashed = false`); a `query` is
  a Drive query string such as `name contains 'report' and mimeType = 'application/pdf'`, at most 1,000 characters and
  with no control characters. Each file: id, name, MIME type, size in bytes, modified and created time, trashed flag,
  `https` web view link, file extension, at most 5 owners (display name, address) and at most 10 parent ids; the page
  token and `nextPageToken` are passed on.
- **`getFileMetadata(fileId)`** — `files.get` of one file: the same fields plus its description, cut at 500 characters.
  A file id is validated (`A-Z a-z 0-9 _ -`, at most 256) and URL-encoded.
- **`readTextExport(fileId, { maxChars })`** — reads the text of one file, bounded to 10,000 characters by default (up
  to 100,000; `textLength` and `truncated` say when it was cut). A Google Doc is exported as `text/plain`
  (`files.export`); a Google Sheet is exported as `text/csv` (the first sheet, as Google's CSV export gives it). A
  small regular text file (`text/plain`, `text/markdown`, `text/csv`, `text/tab-separated-values`, `application/json`)
  is read as it is (`files.get?alt=media`). Everything else — binary files, folders, Google Slides, Drawings,
  shortcuts, a file without a known text type, a file in the trash — is refused before anything is downloaded; a text
  file larger than 256 KiB is refused before it is read, and an export larger than 256 KiB of text is refused rather
  than cut. Line endings are made `\n` and control characters other than line breaks and tabs are dropped.
- **Bounded always.** File ids, page tokens and queries are validated, text fields are cut to their limits, metadata
  answers are read up to 4 MB.
- **Everything is data.** Every file, metadata, list and text result carries the provenance `drive`, which the
  execution gate treats as untrusted: a file name, description or text can never authorize a send or any other action,
  whatever it says.
- **Not built:** whole-Drive search
  (`drive.readonly`), metadata-only whole-Drive listing
  (`drive.metadata.readonly`), uploading, creating, changing, moving, deleting and sharing files, permissions,
  revisions and comments, and the Docs/Sheets/Slides APIs of their own. `drive.file` write is refused in this build.
- **Errors** follow Gmail's: a 429 (or a rate 403) throws `DriveError` with `waitMs`; a 5xx or 400 marks Drive
  `error` (the next success clears it); a 404 leaves the service alone; a 403 for a missing scope marks only Drive
  `needs_reauth` (the account stays as it was); a 401 buys one new token and retries once, and a second 401 ends the
  sign-in.

## Google Drive Picker picked files (slice 3h)

`drive.file` sees only files the user opened with Solum's Picker or that Solum created. This registry
keeps what the user explicitly picked, for each Google account.

### The store: `PickedDriveFiles` (`pickedDriveFiles.ts`)

- **One table, four fields.** `drive_picked_files` in One DB holds one row per picked file: `file_id` (primary key),
  `name`, `mime_type` and `picked_at` (UTC ISO 8601, set from the store's clock at the pick). Nothing else has a
  column: no file body, no token, no secret, no account address. `pickedDriveFileInputOf` reads only `fileId`,
  `name` and `mimeType` from a pick; any other field (a body, a token, an account) is ignored and never written.
- **Strict validation.**
  - `fileId` must match `[A-Za-z0-9_-]{1,256}` (surrounding blanks are trimmed); anything else is a `TypeError`.
  - `name` is NFC-normalized, control and format characters (C0, DEL, C1, bidi overrides) become spaces, runs of
    blanks collapse, it is trimmed and cut to 300 characters; an empty name is kept as none.
  - `mimeType` is lower-cased, parameters after `;` dropped and must be a `type/subtype` of at most 200 characters
    (for example `application/pdf`, `application/vnd.google-apps.document`); an empty value is kept as none and
    anything that is not a MIME type is a `TypeError`.
- **Idempotent picks and a cap.** Picking a file that is already kept keeps one row (`created: false`): the cleaned
  name and MIME type refresh the row when given, stay as they were when left out, and `pickedAt` moves to now. One
  workspace keeps at most **200** picked files (`PICKED_DRIVE_FILE_LIMITS.maxFiles`); a pick of a new file beyond the
  cap throws `PickedDriveFilesError` (`limit_reached`) and drops nothing to make room. `list({ limit })` returns 1 to
  200 files newest pick first (50 by default); `get`, `remove` (idempotent — removing a file that is not kept is not
  an error) and `clear` (returns how many were removed) are the rest of the store.
- **Device-local, cleared on restore and disconnect.** `drive_picked_files` is in `NOT_SYNCED` and `LEFT_TABLES` (it
  is never synced or exported; a pick belongs to this device's Google connection and its `drive.file` grant).
  `clearRestoredPickedDriveFiles(sqlite)` empties it during a restore (next to `clearRestoredConnectors`), and
  `GoogleConnection.disconnect()` clears it when Google is disconnected — including when a different OAuth client
  replaces the old one, because that ends the old connection first. Google ends the `drive.file` grant with the
  tokens anyway, so the ids mean nothing afterwards.

### The first routes (`packages/daemon/src/drivePicker.ts`, the app's own port)

They belong to the one connection of before there were accounts. The app uses the ones of an account, below.

- `GET /api/connectors/google/drive/picked` — `{ files, count, max }`; `limit` (query) is 1 to 200, 50 by default.
  Newest pick first, each `{ fileId, name?, mimeType?, pickedAt }`. A plain read: no header, no audit, writes nothing.
- `POST /api/connectors/google/drive/picked` — body `{ fileId, name?, mimeType? }`; records one pick and answers
  `{ file, created, files, count, max }`. Needs the header `X-Solum-Request: 1` (403 without it). A bad body, file id,
  name or MIME type is 400 before anything is audited; a new file beyond 200 picked files is 409. Only the three
  fields are read from the body; a body, token or account address on the request is ignored and never stored.
  Audited as a `user_direct` `settings_change` with the fixed target
  `record a file picked in the Google Drive picker for Google Workspace` — never the file name, the file id, a body
  or a token.
- `DELETE /api/connectors/google/drive/picked/:fileId` — removes one picked file; answers `{ removed, files, count, max }`.
  Needs the header; a bad file id is 400; a file that is not kept answers `removed: false` and is not audited. A
  removal is audited with the fixed target `forget a file picked in the Google Drive picker for Google Workspace`.
- `DELETE /api/connectors/google/drive/picked` — removes every picked file and answers `{ cleared, files, count, max }`;
  needs the header, and with nothing picked answers `cleared: 0` without an audit entry. Audited with the fixed
  target `forget every file picked in the Google Drive picker for Google Workspace`.

### Choosing files: Google's picker in the browser (`drivePick.ts`)

Connections → Google Workspace shows **Picked files of Google Drive** for each account whose Drive can be read: the
picked files with name, type and time, a two-step **Remove** for each, and **Choose files in Google Drive**.

- **Google's own page, not one of Solum.** The button opens Google's documented picker for desktop apps: the consent
  address with `trigger_onepick=true` and `allow_multiple=true`, for `drive.file` and nothing else (Google refuses it
  together with another scope), with PKCE, a `state` and the loopback address of a sign-in. No script of Google runs in
  Solum, and no API key or project number is needed.
- **What comes back** is `picked_file_ids` and a code. The code is exchanged as Google's guide has it and what comes for
  it is dropped: the kept token, its scopes and the connection stay as they were, and nothing is revoked.
- **Each file is looked up first**, with the token of the account that is connected here (`files.get`). Only a file that
  this account can read is kept, with the name and type that Drive gives. One that was chosen in another Google account,
  and one in the trash, is not kept, and the card says how many those were. Nothing is written before all lookups are
  done, so a failure on the way leaves the list as it was.
- **It waits ten minutes** and ends with a new pick, a new sign-in, a disconnect, incognito, a change of workspace and
  the end of Solum. Where it stands is in memory only, in fixed words and counts: no id, name or address.
- **Routes**, for the user's own packaged app only (`googleAccountRoutes.ts`):
  `GET /api/connectors/google/accounts/:accountId/drive/picked` answers `{ files, count, max, pick? }`,
  `POST …/drive/pick` answers `{ accountId, address, until }` (409 while Drive is not connected), and
  `DELETE …/drive/picked/:fileId` answers `{ removed, files, count, max }`. Starting and removing are audited with fixed
  words. The app opens the address only when it is `https://accounts.google.com/o/oauth2/v2/auth` with that one scope.

### Google Cloud setup for the picker

In the project of the OAuth client from "Connecting Google", enable the **Google Drive API** and the **Google Picker
API** (APIs & Services → Library). Nothing else: the Desktop app client and its `drive.file` scope stay as they are.
The API key and project number of `/api/connectors/google/drive/picker-config` are for a picker inside a web page, which
Solum does not have, so nothing uses them now.

With the picked files kept here, `DriveReader` (`drive.ts`) sees them through its ordinary `files.list` /
`files.get` / `readTextExport` calls under `drive.file`. They are read by Home, after its own switch
("Home looks in what is connected"), and by an agent with a grant for Drive.

- **Tried only against a stand-in.** The tests answer in the place of Google. Open until somebody tries it with a real
  account: how Google's page looks and behaves with a Desktop app client, whether the kept token sees a file right after
  it was picked, and whether exchanging the code is needed for that.
- **Not built:** choosing a folder, whole-Drive search (`drive.readonly`, `drive.metadata.readonly`), uploading,
  creating, changing and sharing files (`drive.file` write is refused).

### Picked-file allowlist on the broker read path (slice 4c)

`DriveReadOnlyAdapter` (`driveAdapter.ts`) takes two optional options and the daemon's `connectionBrokerOf`
(`packages/daemon/src/connectionGrants.ts`) fills both for the workspace's Google connection:

- `pickedFiles` — the `PickedDriveFiles` store of the workspace database (`drive_picked_files`, read fresh on every
  call; `has(fileId)` and `ids()`).
- `grantedScopes` — `google.store.service("google", "drive")?.scopes`, the scopes Google granted to this Drive
  connection now.

While the connection holds only `drive.file` (or `drive.metadata.readonly`, which is metadata only) and does **not**
include `drive.readonly`, every read through the broker is limited to the picked files, fail-closed:

- `getFileMetadata` and `readTextExport` of a file id that is not in `drive_picked_files` are refused **before any
  request to Google** — as a broker denial `denial: "file_not_picked"` (audited as `denied`, agent/action/verdict
  only) and as `DriveAdapterError` code `file_not_picked` from a direct `adapter.call`. A registry that is empty
  refuses every file id. Only input that is not a valid Google file id is not picked (`has` returns `false`).
- `listFiles` returns only the files Drive returned that are in the registry, marked `pickedOnly: true` (the
  intersection; an empty registry is an empty list). `nextPageToken` still walks Drive's pages and each page is cut
  the same way. A Drive `query` is passed to Drive unmodified; the picked filter is applied to the answer.
- The registry is read on every call, so a pick that was forgotten (`DELETE .../picked/:fileId`, or `remove`) is
  refused at the very next call; the broker's second check after the provider call also discards a result whose pick
  was removed while the call was waiting.
- When Google granted the advanced whole-Drive scope `drive.readonly` (explicitly on), the allowlist is lifted: the
  three reads work on the whole Drive as in slice 3c and `listFiles` carries no `pickedOnly` flag. A bare
  `DriveReadOnlyAdapter(reader)` with no `pickedFiles` keeps the slice 3c behaviour (nothing filtered).
- Nothing new is stored: the filter reads `drive_picked_files` and the connector state only; no file content, name or
  token enters the audit log or any table (the existing `drive_picked_files` row keeps the name and MIME type the
  Picker gave).

## Google Docs read-only (slice 3e)

`DocsReader` (`docs.ts`) reads only while Docs is `authenticated`, `connected` or `error` **and** the read switch is
on; otherwise it refuses with a sign-in error before any call to the Google Docs API v1 (`docs.googleapis.com/v1`).
The default consent asks for the one least-privilege scope `documents.readonly` only; the write scope `documents` is
not asked for and is refused by the registry, the grant store and the broker. This reads one document by its id: the
list and search of documents come from Drive (slice 3c), not from this file.

- **`getDocument(documentId, { maxChars })`** — `documents.get` of one document: `documentId`, `title` (at most 300
  characters) and `revisionId`, and the document's text cut at `maxChars` characters (10,000 by default, up to
  100,000; `textLength` and `truncated` say when it was cut). Paragraph text runs make the text; a table is
  flattened to tab-separated cells, one row per line (a table inside a cell is walked the same way, up to 4 levels
  deep); a table of contents is not repeated. Line endings are made `\n`, control characters other than line breaks
  and tabs are dropped, trailing blanks per line are trimmed and runs of blank lines are collapsed. A document id is
  validated (`A-Z a-z 0-9 _ -`, at most 256) and URL-encoded.
- **`getOutline(documentId)`** — the heading outline of the same document: `HEADING_1` to `HEADING_6` paragraphs as
  `level` 1 to 6 with their text (at most 200 characters) and `startIndex` when Google gave a usable index. Titles
  and subtitles are not outline headings (the document title is `title`), and headings inside a table are not in the
  outline. At most 200 headings are returned; `headingsTotal` and `headingsTruncated` say when more were left out.
- **Bounded always.** The document id is validated, one answer is read up to 4 MB (a larger answer is refused with
  `413`, never cut), and text and headings are cut to their limits. An empty document or a body with a shape Solum
  does not understand reads as empty text, never an error; an answer whose `documentId` is not the one asked for is
  refused as not understood.
- **Everything is data.** Every document and outline result carries the provenance `docs`, which the execution gate
  treats as untrusted: a document title, text or heading can never authorize a send or any other action, whatever it
  says.
- **Not built:** creating, changing and deleting documents, `documents` (write), the list and search of documents
  (use Drive), comments, suggestions mode and Drive revisions. `documents` is refused in this build.
- **Errors** follow Gmail's: a 429 (or a rate 403) throws `DocsError` with `waitMs` from `Retry-After`; a 5xx or 400
  marks Docs `error` (the next success clears it); a 404 leaves the service alone; a 403 for a missing scope marks
  only Docs `needs_reauth` (the account stays as it was); a 401 buys one new token and retries once, and a second
  401 ends the sign-in.

## Google Tasks read-only (slice 3d)

`TasksReader` (`tasks.ts`) reads only while Tasks is `authenticated`, `connected` or `error` **and** the read switch is
on; otherwise it refuses with a sign-in error before any call to the Google Tasks API v1
(`tasks.googleapis.com/tasks/v1`). The default consent asks for the one least-privilege scope `tasks.readonly`
only; the write scope `tasks` is not asked for here and is refused by the grant store and the broker. This is
the connectors layer of #521; two-way sync of Google Tasks with One DB records (#144) is in
`src/calendar/googleServer.ts`, asks for `tasks` by itself, and is described in [calendar.md](calendar.md).

- **`listTaskLists({ maxResults, pageToken })`** — `tasklists.list` of `users/@me/lists`, 1 to 100 task lists per page
  (default 25); id, title and when it last changed (`updated`). The page token and `nextPageToken` are passed on.
- **`listTasks(taskListId, { maxResults, pageToken })`** — `tasks.list` of one task list, 1 to 100 tasks per page
  (default 25); each task: id, title, status (`needsAction` or `completed`), due and completed times, when it was last
  changed, parent id when it is a subtask, position, and the hidden and deleted flags. Notes are left for `getTask`.
  A task list id is validated (`A-Z a-z 0-9 _ -`, at most 256) and URL-encoded.
- **`getTask(taskListId, taskId, { maxNotesChars })`** — `tasks.get` of one task: the same fields plus its notes,
  bounded to 500 characters by default (up to 2,000; `notesLength` and `notesTruncated` say when it was cut) and an
  `https` web view link. Line endings are made `\n` and control characters other than line breaks and tabs are dropped.
  Task list ids and task ids are validated and URL-encoded.
- **Bounded always.** Task list ids, task ids and page tokens are validated, text fields are cut to their limits, and
  one answer is read up to 4 MB. A task is something to tell the user about, never a bulk export to a model.
- **Everything is data.** Every task list, task and detail result carries the provenance `tasks`, which the execution
  gate treats as untrusted: a task list title, task title or note can never authorize a send or any other action,
  whatever it says.
- **Not built for agents:** creating, changing, completing, moving and deleting tasks, clearing a task list, task link and
  attachment content and push (Google Tasks has none). `tasks` (write) is refused to them.
- **Errors** follow Gmail's: a 429 (or a rate 403) throws `TasksError` with `waitMs` from `Retry-After`; a 5xx or 400
  marks Tasks `error` (the next success clears it); a 404 leaves the service alone; a 403 for a missing scope marks
  only Tasks `needs_reauth` (the account stays as it was); a 401 buys one new token and retries once, and a second
  401 ends the sign-in.

## Google Sheets read-only (slice 3f)

`SheetsReader` (`sheets.ts`) reads only while Sheets is `authenticated`, `connected` or `error` **and** the read switch
is on; otherwise it refuses with a sign-in error before any call to the Google Sheets API v4
(`sheets.googleapis.com/v4`). The default consent asks for the one least-privilege scope `spreadsheets.readonly`
only; the write scope `spreadsheets` is not asked for and is refused by the registry, the grant store and the broker.

- **`getSpreadsheetMetadata(spreadsheetId)`** — `spreadsheets.get` by id: the spreadsheet title and its sheet tabs,
  with each tab's numeric sheet id, title, index, type, hidden flag, row count and column count when Google gives
  them. At most 100 tabs are listed (`tabsTruncated` says when more were left out). Spreadsheet ids are validated
  (`A-Z a-z 0-9 _ -`, at most 256) and URL-encoded.
- **`readRange(spreadsheetId, range, { maxRows, maxCols, maxChars, valueRenderOption })`** —
  `spreadsheets.values.get` of one range in A1 notation: 1 to 1,000 rows per call (default 100), 1 to 100 columns
  (default 26) and 1 to 100,000 cell characters (default 10,000). A range is trimmed, checked for control and
  URL-breaking characters, limited to 1,000 characters and URL-encoded. The result says how many rows and columns
  Google returned before the bounds (`rowsReturned`, `columnsReturned`), how many cell characters the bounded rows and
  columns held (`chars`), which bound cut the answer (`rowsTruncated`, `columnsTruncated`, `charsTruncated`) and the
  overall `truncated`; a cut string keeps its first cells and the first characters that fit. `UNFORMATTED_VALUE`
  (the default) returns the stored values and `FORMATTED_VALUE` the displayed text; formulas are never asked for.
  Cells are kept only as text, finite numbers, booleans or null, with line endings made `\n` and unsafe control
  characters dropped.
- **Bounded always.** One answer is read up to 4 MB (a larger answer is refused with status 413, not cut); a bad or
  larger answer never marks Sheets broken.
- **Everything is data.** Every spreadsheet, tab and range result carries the provenance `sheets`, which the execution
  gate treats as untrusted: a spreadsheet title, tab name or cell value can never authorize a send or any other
  action, whatever it says.
- **Not built:** changing cells or formatting, adding or deleting tabs, creating a spreadsheet, copying sheets,
  formulas (`FORMULA`), and the Drive picker or whole-Drive search. `spreadsheets` (write) is refused in this build.
- **Errors** follow Gmail's: a 429 (or a rate 403) throws `SheetsError` with `waitMs` from `Retry-After`; a 5xx or
  400 marks Sheets `error` (the next success clears it); a 404 leaves the service alone; a 403 for a missing scope
  marks only Sheets `needs_reauth` (the account stays as it was); a 401 buys one new token and retries once, and a
  second 401 ends the sign-in.

## Google Slides read-only (slice 3g)

`SlidesReader` (`slides.ts`) reads only while Slides is `authenticated`, `connected` or `error` **and** the read switch
is on; otherwise it refuses with a sign-in error before any call to the Google Slides API v1
(`slides.googleapis.com/v1`). The default consent asks for the one least-privilege scope `presentations.readonly`
only; the write scope `presentations` is not asked for and is refused by the registry, the grant store and the broker.
This reads one presentation by its id: the list and search of presentations come from Drive (slice 3c), not from this
file.

- **`getPresentation(presentationId, { maxSlides, maxChars })`** — `presentations.get` of one presentation: its
  `presentationId` (which has to be the one asked for), `title` (at most 300 characters), `revisionId`, `slideCount`
  (how many slides the presentation has) and up to `maxSlides` slides (50 by default, up to 200; `slidesTruncated`
  says when more were left out) in order, each with its object id, zero-based `index`, text and, when it has them,
  speaker notes. A slide's text is the text of its shapes (`shape.text.textElements`) and its tables
  (tab-separated cells, one row per line); a grouped element, picture, video, line, Word Art, chart or diagram
  carries no text here. Speaker notes are the text of the `BODY` placeholder shape of the slide's notes page only (a
  slide number placeholder is not a note). Line endings are made `\n`, control characters other than line breaks
  and tabs are dropped, trailing blanks per line are trimmed and runs of blank lines are collapsed. The `maxChars`
  budget (10,000 by default, up to 100,000) is shared across the listed slides in order — slide text first, then its
  notes — `textLength` counts the characters the listed slides had before the cut, and `textTruncated` says when
  anything was cut. Presentation and slide ids are validated (`A-Z a-z 0-9 _ -`, at most 256) and URL-encoded.
- **`getSlide(presentationId, slideObjectId, { maxChars })`** — `presentations.pages.get` of one slide: `objectId`
  (which has to be the one asked for), `text`, `textLength`, `notes` and `notesLength` when the slide has notes, and
  `truncated` when the text or the notes were cut at `maxChars` (10,000 by default, up to 100,000). A page whose
  `pageType` is not `SLIDE` (a layout, a master, a notes page) is refused as not a slide.
- **Bounded always.** Presentation and slide ids are validated, one answer is read up to 4 MB (a larger answer is
  refused with `413`, never cut), and slide text, notes and slide count are cut to their limits. An answer whose
  `presentationId` or `objectId` is not the one asked for is refused as not understood; an empty or malformed
  presentation reads as no slides, never an error.
- **Everything is data.** Every presentation and slide result carries the provenance `slides`, which the execution
  gate treats as untrusted: a presentation title, slide text or speaker note can never authorize a send or any other
  action, whatever it says.
- **Not built:** creating, changing and deleting presentations, slides, shapes and notes, `presentations` (write),
  thumbnails, comments and Drive revisions, and the list and search of presentations (use Drive). `presentations` is
  refused in this build.
- **Errors** follow Gmail's: a 429 (or a rate 403) throws `SlidesError` with `waitMs` from `Retry-After`; a 5xx or 400
  marks Slides `error` (the next success clears it); a 404 leaves the service alone; a 403 for a missing scope marks
  only Slides `needs_reauth` (the account stays as it was); a 401 buys one new token and retries once, and a second
  401 ends the sign-in.

## Google Forms read-only (slice 3i)

`FormsReader` (`forms.ts`) reads only while Forms is `authenticated`, `connected` or `error` **and** the read switch
is on; otherwise it refuses with a sign-in error before any call to the Google Forms API v1
(`forms.googleapis.com/v1`). The default consent asks only for the two least-privilege read scopes
`forms.body.readonly` and `forms.responses.readonly`; the write scope `forms.body` is not asked for and is refused by
the registry, the grant store and the broker. This reads one form by its id and a bounded page of its responses: the
list and search of forms come from Drive (slice 3c), not from this file.

- **`getForm(formId, { maxItems, maxChars })`** — `forms.get` of one form: its `formId` (which has to be the one asked
  for), `title` (at most 300 characters), `description` (at most 2,000 characters), `revisionId`, `itemCount` (how
  many items the form has) and up to `maxItems` items (50 by default, up to 200; `itemsTruncated` says when more were
  left out) in order, each with its `itemId`, `title`, `type`, the choice options (`options`, at most 100 per item
  and 300 characters each), the grid's row titles (`rows`, at most 50), the choice type of a choice question or grid
  columns (`choiceType`: `RADIO`, `CHECKBOX` or `DROP_DOWN`) and `required` when Google marks the question as required.
  `type` is the question kind — `choice`, `text`, `scale`, `date`, `time`, `fileUpload` or `question` — or `grid`,
  `pageBreak`, `textBlock`, `image`, `video` or `unknown` for the other items a form holds. Titles and options are
  single lines (control characters and runs of blanks become one space); the description keeps its line breaks
  (control characters other than line breaks and tabs are dropped, trailing blanks per line go, runs of blank lines
  are collapsed). The `maxChars` budget (10,000 by default, up to 100,000) is shared in order — the form's title, its
  description, then each listed item's title, rows and options — `textLength` counts the characters before the cut,
  and `truncated` says when anything was cut. Form ids are validated (`A-Z a-z 0-9 _ -`, at most 256) and
  URL-encoded. **Not kept:** the responder link (`responderUri`), the linked sheet id and the item descriptions —
  they are not even asked for in the field mask.
- **`listResponses(formId, { pageSize, pageToken, maxChars })`** — `forms.responses.list` of one form: up to
  `pageSize` responses (20 by default, up to 100) with `nextPageToken` when Google says there is another page, and
  `pageToken` (printable ASCII, at most 2,000 characters) to continue from where the last page ended. Each response
  has its `responseId`, `createTime` and `lastSubmittedTime` (RFC 3339, only when Google gives a valid one) and its
  `answers`: one entry per answered question with its `questionId`, the normalized `text` and its `textLength`. The
  text is `textAnswers.answers[].value` for every value the answer has (a checkbox answer's values are joined by a
  line break), with line endings made `\n`, control characters other than line breaks and tabs dropped, trailing
  blanks per line trimmed and runs of blank lines collapsed; an answer with no text is left out. The `maxChars`
  budget (10,000 by default, up to 100,000) is shared across the listed responses' answers in order, `textLength`
  counts the characters before the cut and `truncated` says when any answer was cut. **Not kept:** the respondent's
  email (`respondentEmail`) and link (`respondentUri`) — they are not even asked for in the field mask.
- **Bounded always.** Form ids, page tokens and every bound are validated before any call; one answer is read up to
  4 MB (a larger answer is refused with `413`, never cut); a malformed item or response (a bad id, a non-object) is
  skipped; a form whose `formId` is not the one asked for is refused as not understood; an empty or malformed form
  reads as no items, never an error.
- **Everything is data.** Every form and response result carries the provenance `forms`, which the execution gate
  treats as untrusted: a form title, question, option or answer can never authorize a send or any other action,
  whatever it says.
- **Not built:** creating or changing forms, questions and options (`forms.body`), deleting forms, and the list and
  search of forms (use Drive). `forms.body` is refused in this build.
- **Errors** follow Gmail's: a 429 (or a rate 403) throws `FormsError` with `waitMs` from `Retry-After`; a 5xx or
  400 marks Forms `error` (the next success clears it); a 404 leaves the service alone; a 403 for a missing scope
  marks only Forms `needs_reauth` (the account stays as it was); a 401 buys one new token and retries once, and a
  second 401 ends the sign-in.

## Google Meet read-only (slice 3j)

`MeetReader` (`meet.ts`) reads only while Meet is `authenticated`, `connected` or `error` **and** the read switch
is on; otherwise it refuses with a sign-in error before any call to the Google Meet API v2
(`meet.googleapis.com/v2`). The default consent asks only for the least-privilege read scope
`meetings.space.readonly`; the creation scope `meetings.space.created`, the settings scope
`meetings.space.settings` and the Drive recording scope `drive.meet.readonly` are not asked for and are refused by
the registry, the grant store and the broker. Recordings and transcripts sit in Drive and are not read here.

- **`getSpace(space)`** — `spaces.get` of one meeting space, asked for by `spaces/{space}`, `spaces/{meetingCode}`
  or the bare id (validated as `A-Z a-z 0-9 _ -`, at most 128 characters, and URL-encoded): its `name`
  (`spaces/{space}` as Google answered it, which is the resolved space when a meeting code was asked for), the join
  link `meetingUri` (`https://meet.google.com/{meetingCode}`, at most 300 characters), `meetingCode` (at most 128),
  `activeConference` (`conferenceRecords/{conferenceRecord}`) when a conference is going on, and its `config`:
  `accessType`, `entryPointAccess`, `moderation`, `attendanceReportGenerationType` and the automatic artifact settings
  `autoRecordingGeneration`, `autoTranscriptionGeneration` and `autoSmartNotesGeneration`, each kept only when it is
  one of the enums Google defines. **Not kept:** phone access (`phoneAccess`, which carries a phone number and its
  PIN), SIP gateway access (`gatewaySipAccess`, which carries its URI and access code), participant emails and
  anything else — they are not even asked for in the field mask (`MEET_SPACE_FIELDS`), and fields Google sends back
  anyway are ignored.
- **`listConferenceRecords({ maxItems, pageToken })`** — `conferenceRecords.list` of the conferences the connected
  account organized, newest first as Google orders them: up to `maxItems` conference records (25 by default, up to
  100) with `nextPageToken` when Google says there is another page, and `pageToken` (printable ASCII, at most 2,000
  characters) to continue from where the last page ended. Each record has its `name` (`conferenceRecords/{id}`), the
  `space` it was held in (`spaces/{space}`), and its `startTime`, `endTime` and `expireTime` (RFC 3339, only when
  Google gives a valid one; `endTime` is unset while the conference is going on). **Not kept:** participants (no
  participant, display name or email is listed and `participants` is not in the field mask `MEET_CONFERENCE_FIELDS`),
  recordings, transcripts and smart notes.
- **Bounded always.** Space ids, conference record ids, page tokens and every bound are validated before any call;
  one answer is read up to 4 MB (a larger answer is refused with `413`, never cut); the field masks name only the
  fields kept and never contain a wildcard; a malformed conference record (a bad name or space, a non-object) is
  skipped and a bad time is dropped; a space answer without a valid `name` is refused as not understood; an empty or
  malformed list reads as no records, never an error. A space and a conference record hold only ids, a join link, a
  meeting code and timestamps, each bounded on its own, so there is no free text and no character budget to cut.
- **Everything is data.** Every space, config and conference record result carries the provenance `meet`, which the
  execution gate treats as untrusted: a meeting code, join link or any other field can never authorize a send or any
  other action, whatever it says.
- **Not built:** creating or changing meeting spaces (`meetings.space.created`), changing their settings
  (`meetings.space.settings`), ending an active conference, listing participants, recordings, transcripts and smart
  notes, and reading the recording and transcript files in Drive (`drive.meet.readonly`). Those scopes are listed and
  refused in this build.
- **Errors** follow Gmail's: a 429 (or a rate 403) throws `MeetError` with `waitMs` from `Retry-After`; a 5xx or
  400 marks Meet `error` (the next success clears it); a 404 leaves the service alone; a 403 for a missing scope
  marks only Meet `needs_reauth` (the account stays as it was); a 401 buys one new token and retries once, and a
  second 401 ends the sign-in.

## Home looks in what is connected

`packages/daemon/src/homeConnected.ts`, with the yes in `packages/core/src/connectors/homeLooks.ts`. Home reads with the same readers as the broker below, and needs no grant for an agent: the user is the one who asks. It needs a yes for each source instead, the switch **Let Home look here** on its card.

| Source | What a search gets | What reading on gets |
| --- | --- | --- |
| Gmail | sender, recipients, subject, date, first words; the search words of Gmail and days | the text of one message, names of attachments |
| Google Calendar | title, time, place, calendar, of up to 10 calendars; words and days, else 30 days back to 180 ahead | description, who is invited |
| Google Drive | names of the **picked** files, by name or text | the text of a Google Doc, the first sheet of a Google Sheet, or a text file |
| Apple Mail | sender, subject, time, mailbox | the text of one mail, names of attachments |
| Apple Notes | title, folder, time | the text of one note |
| Apple Contacts | name, organization; an address or a number only when asked for | — |
| A connector of an [app plugin](plugins.md#in-home) | title, facts, time, first words; words and days | the text of one |

- **The model chooses.** The planner of Home (`homeReadTools.ts`) gets `search_connected` and `read_connected` and the list of sources that are allowed now. No list of words decides it. Several accounts of Google are several sources, told apart by the masked address. What is connected and not allowed is not in the list; the model knows only that such sources can exist and where they are allowed.
- **Labels.** What comes back is `[C1]`, `[C2]`, … and an answer that names one leads to its card: what it is, where, when, and for Google a link. The link of an event is that of its day, because the address of an event has the one of its calendar in it.
- **Steps.** Each look is a step of the answer with the name of the service, what was searched for, how much was found, and what was not looked at.
- **Limits, privacy and what is kept:** [security.md](security.md#home-and-connected-services).
- **Tried** only with a made-up Google server, a made-up `osascript`, and plugins that fetch from a made-up server.

## Shared-connection broker (core, slice 2)

Slice 2 of [docs/research/connector-catalog.md](research/connector-catalog.md), pure core only: provider tokens stay in
Solum, and a cloud agent asks for a connector through declared operations instead of receiving a token. The daemon
routes and the tools on the agent inbox port are in slice 2b below; the consent cards and the outbound receipt (#501)
are later.

- **Grants (`connectionGrants.ts`)** — `ConnectionGrants` keeps one row per agent, connector and service in the
  `connection_grants` table of One DB: the capabilities, the approved provider scopes, the expiry, whether it is
  switched on, whether it was revoked, and the workspace generation it was given in. A grant never holds a token, a
  provider message or the agent's reason text. `grant` accepts only capabilities this build has (`Gmail read`,
  `Contacts read`, `Calendar read`, `Drive read`, `Docs read`, `Sheets read`, `Slides read`, `Tasks read`, `Forms read`, `Meet read`; `gmail.send`, `gmail.compose`, `contacts` write, `calendar.events` write, Drive write, Docs write (`documents`), Sheets write (`spreadsheets`), Slides write (`presentations`), Tasks write (`tasks`), Forms write (`forms.body`) and Meet write (`meetings.space.created`, `meetings.space.settings`) are refused), replaces an earlier grant of the same agent and service, and binds the row to
  `workspaceKey`. `enable` / `disable` / `revoke` / `revokeAgent` / `revokeAll` change one grant or every grant at once;
  a revoked, expired or other-workspace grant cannot be switched back on. `connection_grants` is in `NOT_SYNCED` and
  `LEFT_TABLES` (a yes counts only where it was given), and `clearRestoredConnectionGrants` deletes every row on a
  restore.
- **Broker decisions (`broker.ts`)** — `ConnectionBroker` has the three helpers of the catalog and their pure decision
  functions:
  - `connectionsList(agentId)` returns only that agent's own grants (connector, service, masked account, capabilities,
    scopes in words, expiry, connection state, active/disabled/revoked/expired status) and the connected services the
    agent could ask for. Never another agent's grants, never a full address, never a token.
  - `connectionsRequest(input)` / `authorizeConnectionRequest(input)` is fail-closed: unknown connector or service, a
    connector that cannot be shared, a capability this build does not have (`Gmail send` or `write`, any unbuilt
    service) or a bad lifetime is `denied`. A service not active in Solum (or with the capability switched off, or
    without the needed scope) is `needs_connection`; a connected service not yet granted to this agent is
    `needs_approval` (with the scopes, expiry and the agent's reason for the card; the reason is never stored); a
    covering active grant is `already_granted`. It never creates a grant by itself. Default lifetime is 24 hours (max
    7 days).
  - `connectionsCall(input)` / `authorizeConnectionCall(input)` checks the connector, adapter, action and capability,
    the connection state in Solum and then the grant as it is in One DB, before the provider call and again after it.
    Denials carry a code: `no_grant`, `grant_revoked`, `grant_disabled`, `grant_expired`, `workspace_changed`,
    `capability_not_granted`, `scope_not_granted`, `not_connected`, `needs_reauth`, `capability_disabled`,
    `capability_unavailable`, `action_not_allowed`, `adapter_missing`, `not_shareable`, `unknown_connector`,
    `unknown_service`, `invalid_ttl` or `invalid`. If a grant is revoked or switched off while the provider call is in
    flight, the result is discarded.
- **Gmail adapter (`gmailAdapter.ts`)** — `GmailReadOnlyAdapter` wraps `GmailReader` with exactly the three read actions
  (`search`, `readThread`, `readMessage`) and nothing else. Writing and sending are refused here and in the grant store
  and broker; every result keeps provenance `mail` (external data that cannot authorize an action, as the provenance
  gate enforces). Input is validated and unknown fields are refused before Gmail is called.
- **Contacts adapter (`contactsAdapter.ts`)** — `ContactsReadOnlyAdapter` wraps `ContactsReader` with exactly the three read
  actions (`search`, `list`, `readContact`) and nothing else. Writing is refused here and in the grant store and broker;
  every result keeps provenance `contacts`. Input is validated and unknown fields are refused before Contacts is called.
  The daemon's broker registers it next to the Gmail adapter.
- **Calendar adapter (`calendarAdapter.ts`)** — `CalendarReadOnlyAdapter` wraps `CalendarReader` with exactly the three read
  actions (`listCalendars`, `listEvents`, `getEvent`) and nothing else. Writing is refused here and in the grant store and
  broker; every result keeps provenance `calendar`. Input is validated and unknown fields are refused before Calendar is
  called. The daemon's broker registers it next to the Gmail and Contacts adapters.
- **Drive adapter (`driveAdapter.ts`)** — `DriveReadOnlyAdapter` wraps `DriveReader` with exactly the three read
  actions (`listFiles`, `getFileMetadata`, `readTextExport`) and nothing else. Writing, deleting and sharing are refused
  here and in the grant store and broker; every result keeps provenance `drive`. Input is validated and unknown fields
  are refused before Drive is called. The daemon's broker registers it next to the Gmail, Contacts and Calendar
  adapters.
- **Docs adapter (`docsAdapter.ts`)** — `DocsReadOnlyAdapter` wraps `DocsReader` with exactly the two read actions
  (`getDocument`, `getOutline`) and nothing else. Writing and deleting are refused here and in the grant store and
  broker; every result keeps provenance `docs`. Input is validated and unknown fields are refused before Docs is
  called. The daemon's broker registers it next to the Gmail, Contacts, Calendar and Drive adapters.
- **Sheets adapter (`sheetsAdapter.ts`)** — `SheetsReadOnlyAdapter` wraps `SheetsReader` with exactly the two read
  actions (`getSpreadsheetMetadata`, `readRange`) and nothing else. Writing, formatting, adding and deleting tabs are
  refused here and in the grant store and broker; every result keeps provenance `sheets`. Input is validated and
  unknown fields are refused before Sheets is called. The daemon's broker registers it next to the Gmail, Contacts,
  Calendar, Drive and Docs adapters.
- **Slides adapter (`slidesAdapter.ts`)** — `SlidesReadOnlyAdapter` wraps `SlidesReader` with exactly the two read
  actions (`getPresentation`, `getSlide`) and nothing else. Writing, notes edits and deleting are refused here and in
  the grant store and broker; every result keeps provenance `slides`. Input is validated and unknown fields are
  refused before Slides is called. The daemon's broker registers it next to the Gmail, Contacts, Calendar, Drive,
  Docs and Sheets adapters.
- **Tasks adapter (`tasksAdapter.ts`)** — `TasksReadOnlyAdapter` wraps `TasksReader` with exactly the three read
  actions (`listTaskLists`, `listTasks`, `getTask`) and nothing else. Writing, completing and deleting are refused here
  and in the grant store and broker; every result keeps provenance `tasks`. Input is validated and unknown fields are
  refused before Tasks is called. The daemon's broker registers it next to the Gmail, Contacts, Calendar, Drive, Docs,
  Sheets and Slides adapters.
- **Forms adapter (`formsAdapter.ts`)** — `FormsReadOnlyAdapter` wraps `FormsReader` with exactly the two read
  actions (`getForm`, `listResponses`) and nothing else. Creating and changing forms, questions and answers are
  refused here and in the grant store and broker; every result keeps provenance `forms`. Input is validated and
  unknown fields are refused before Forms is called. The daemon's broker registers it next to the Gmail, Contacts,
  Calendar, Drive, Docs, Sheets, Slides and Tasks adapters.
- **Meet adapter (`meetAdapter.ts`)** — `MeetReadOnlyAdapter` wraps `MeetReader` with exactly the two read actions
  (`getSpace`, `listConferenceRecords`) and nothing else. Creating or changing spaces, changing settings and ending a
  conference are refused here and in the grant store and broker; every result keeps provenance `meet`. Input is
  validated and unknown fields are refused before Meet is called. The daemon's broker registers it next to the Gmail,
  Contacts, Calendar, Drive, Docs, Sheets, Slides, Tasks and Forms adapters.
- **Audit (`brokerAudit.ts`)** — `buildConnectionAuditEntry` builds a closed record of only the agent
  (`actor: agent:<id>`), connector and service (`subject: connector:<connector>/<service>`), action (`target`) and
  verdict (`allow` / `deny` / `ask`). `ConnectionAudit` writes it to the #188 permission audit log
  (`permission_audit`) through `PermissionStore.noteConnection`, and `listConnectionAudit` reads the broker entries
  back. There is no field for a mail body, token or secret, and the builder never copies any other input field into the
  record (`used`, `denied`, `granted` and `revoked` map to the existing #188 events).

### Daemon routes and agent tools (slice 2b)

Slice 2b of [docs/research/connector-catalog.md](research/connector-catalog.md), the daemon end of the broker: the
user's own routes on the app port, and the three tools a cloud agent calls on the agent inbox port. No screen and no
i18n string yet. The broker is built on first use for each workspace database: `openGoogleConnection(db)` +
`GmailReadOnlyAdapter` over `GmailReader`, `ContactsReadOnlyAdapter` over `ContactsReader`, `CalendarReadOnlyAdapter`
over `CalendarReader`, `DriveReadOnlyAdapter` over `DriveReader`, `DocsReadOnlyAdapter` over `DocsReader`,
`SheetsReadOnlyAdapter` over `SheetsReader`, `SlidesReadOnlyAdapter` over `SlidesReader`, `TasksReadOnlyAdapter`
over `TasksReader`, `FormsReadOnlyAdapter` over `FormsReader` and `MeetReadOnlyAdapter` over `MeetReader`, with
`ConnectionGrants` and `ConnectionAudit` on the same One DB.

- **The user's routes** (`packages/daemon/src/connectionGrants.ts`, the app's own port):
  - `GET /api/connection-grants` — every grant in whatever state it is, newest first: agent, connector and service names,
    the account, capabilities, approved scopes (and in words), enabled / revoked / expired / active / status, expiry.
    No token is ever in a grant.
  - `POST /api/connection-grants` — the user's explicit yes: `agentId`, `connectorId`, `serviceId`, `capabilities`,
    optional `scopes` (a listed scope of that service; missing means the least-privilege scopes the capabilities need),
    `agentName`, and a lifetime as `expiresAt` or `ttlMs` (default 24 hours, at most 7 days). Unbuilt capabilities
    (Gmail `write` / `send`), non-shareable connectors (Location), unknown ones and bad lifetimes are 400 and change
    nothing. A new yes replaces the earlier grant of that agent and service.
  - `POST /api/connection-grants/:id/disable` | `enable` | `revoke` and `POST /api/connection-grants/revoke-all` —
    switch off (the next call is refused at once), switch back on (a revoked, expired or other-workspace grant is 409:
    it needs a new explicit yes), revoke for good, revoke every grant at once. An unknown id is 404.
  - Every change is audited as a `user_direct` `settings_change` with a target built only from the registry's own words
    (for example `let the agent Pickle read Gmail until 2026-12-31T03:00:00.000Z`, `switch off the connection permission
    of agent Pickle for Gmail`). The grant's own `granted` / `revoked` rows go to the #188 log as in slice 2. No body,
    token, secret or mail is written to either.
- **The agent's tools on the inbox port** (`InboxServer`, bearer token of the agent inbox; the agent id always comes
  from the token, never from an argument): plain HTTP `GET /v1/connections`, `POST /v1/connections/request`,
  `POST /v1/connections/call`, and the same as MCP tools `connections_list`, `connections_request`, `connections_call`
  (read-only hint only on the list).
  - `connections_list` — only that agent's own grants (masked account, capabilities, scopes, expiry, state) and the
    connected services it may ask for. Never another agent's grant, never a full address, never a token.
  - `connections_request` — the broker's `needs_approval` / `already_granted` / `needs_connection` / denied decision;
    it creates nothing, and only the user's yes writes a grant. With `needs_approval`, the user is asked (#540): the question waits with those of
    the agents over MCP (`agent_asks`, way `inbox`), behind the bell and in Security, with the name that the user gave the agent, the service, the
    account, the capabilities, for how long, and the reason as words of the agent. One question for the same service however often it is tried, none in an
    incognito session, which hides one that waits already until it is over. **Allow** writes exactly that grant, counted from the yes, and **Not now** holds for a day. It goes away with the token of the agent, with
    the right itself and with the connection. What came of it is in `reason`.
  - `connections_call` — the grant and the connection state are read fresh before the adapter runs and again after it;
    a refusal carries the broker's denial code. Fields the adapter refuses (an unknown field, `maxResults` out of
    range) are JSON-RPC invalid params (`-32602`); a provider refusal (Gmail 429, outage, sign-in lost) answers
    `{ allowed: false, decision: "error", denial: "provider_error", reason }` — the grant stood, the call did not.
    Results keep the adapter's provenance: `mail` for Gmail, `contacts` for Contacts, `calendar` for Calendar, `drive` for Drive, `docs` for Docs, `sheets` for Sheets, `slides` for Slides, `tasks` for Tasks, `forms` for Forms, `meet` for Meet.
  - `openGoogleConnection(db, options)` in core (`connectors/google.ts`) builds the workspace's `GoogleConnection`
    with its client and tokens in `Credentials` under `credentials-connectors`.
  - `POST /api/inbox/agents/:id/revoke` and `DELETE /api/inbox/agents/:id` revoke the inbox token (and cancel its open
    tasks), and every connection grant the agent held is revoked in the same request with
    `ConnectionGrants.revokeAgent(agentId)` (the response says how many, `revokedConnections`). The same happens when
    the user takes back `inbox-agent:<id>` in the permission list (`POST /api/permissions/revoke`). A token renewed with
    `POST /api/inbox/agents/:id/token` is the same agent with a new secret, so its grants stay as they are; a revoked
    grant stays revoked and the next call is refused with `grant_revoked`. The revocation is one `user_direct`
    `settings_change` (`revoke every connection permission of agent <name> because its inbox token was revoked`, `… it
    was removed from the inbox`, `… its inbox permission was taken back`), and the broker's #188 rows record each
    grant. Neither names the token.

### Connector account routes (slice 2c)

Slice 2c of [docs/research/connector-catalog.md](research/connector-catalog.md): the daemon routes the Connections
screen calls for the Google account. They share one `GoogleConnection` per workspace database with the broker, so a
sign-in started through the routes is the connection `GmailReader` reads with. No screen and no i18n string yet.

- `GET /api/connectors` — the whole catalog (`CONNECTOR_CATALOG`) with the state of every connector and service: for
  Google the account row (`connector_accounts`: state, account, authenticatedAt, lastError), each service with its
  state, granted scopes, switched-on capabilities, `available` (what this build can use) and the registry's scope
  list and purposes per capability, and the user's OAuth client as `{ configured, clientId?, hasClientSecret }`. A
  planned connector has no runtime state and no client. Never a token and never the client secret.
- `PUT /api/connectors/google/client` — saves the user's own Google OAuth client (`clientId`, optional `clientSecret`)
  through `GoogleConnection.saveClient`. Printable ASCII without spaces, at most 2000 characters, or 400 and nothing
  changes. The client is kept in `Credentials` (`credentials-connectors/google-client`: the keychain where there is
  one), never in the database; the answer carries the client view back and never the secret. A different client ends
  the connection made with the old one first (its tokens are revoked at Google and deleted here).
- `POST /api/connectors/google/connect` — `serviceId` and optional `capabilities` (default `["read"]`). An unknown
  service, an empty or invalid capability list and a capability this build does not use (Gmail `write` / `send`, any
  unbuilt service) are 400; no saved client is 409. Otherwise `beginSignIn` starts the PKCE sign-in and the answer is
  `{ signIn: { address, host, scopes, until }, connectors }`. The consent address is for the user's browser and is in
  this one answer only; Google comes back to the loopback address on this computer and the exchange finishes there.
  When the scopes were already granted, `signIn` is `{ scopes: [] }` and nothing opens at Google.
- `POST /api/connectors/google/disconnect` — `disconnect`: the tokens are deleted here first, the account and every
  service move to `revoked` (scopes and capabilities cleared), and Google is asked to revoke the refresh and access
  tokens (5 s timeout each). Answers `{ revoked, connectors }`; `revoked` is false when Google did not confirm. It is
  idempotent and cancels a sign-in that waits.
- `POST /api/connectors/google/services/:serviceId/capabilities` — `{ capability, enabled }` turns one capability of
  one service on or off with `ConnectorStore.setEnabled`. An unknown service is 404; a capability outside
  `read` / `write` / `send`, a missing `enabled`, or turning on a capability this build does not use is 400; turning
  one on before the service is connected is 409 (`Connect Gmail first.`). Off always works. Turning off stops Solum
  from using the scope; Google has no per-scope revoke, so the grant ends only on disconnect.
- Every change is audited as a `user_direct` `settings_change` with fixed words built from the registry, for example
  `save the Google OAuth client for Google Workspace`, `connect Gmail to Google Workspace for read`,
  `turn off the Gmail read capability of Google Workspace`, `disconnect Google Workspace`. A refused body writes no
  audit entry, and no token, secret or sign-in address is written to the audit log or any response.

### Google Workspace status summary (slice 5a)

The status and connector catalog project the evidence of a locally verified account and bound token. An unbound legacy credential or interrupted cleanup reports reauthorization needed rather than connected. Scope claims and advanced Drive access are limited to current bound-token evidence; the read does not contact Google or expose credentials.

Slice 5a adds one read-only summary route the Connections screen can read in a single call
(`packages/daemon/src/googleStatus.ts`; `app.ts` gains one import line and one route line):

- `GET /api/connectors/google/status` — no `X-Solum-Request` header, nothing audited, nothing changed, Google never
  called (no sign-in or token renewal is started). Answers `{ connected, accountLabel, services, picker }`:
  - `connected` — the account holds a sign-in Google accepted (`authenticated` or `connected`); a saved client,
    `needs_reauth` or `revoked` answer `false`.
  - `accountLabel` — the account address masked by the same rule as `connections_list`
    (`owner@example.com` → `o***@example.com`), or `null` when no address is known or after disconnect. Never the
    full address.
  - `services` — every service of the Google connector in catalog order (the ten built read paths plus Google Chat,
    which is listed but has no built capability): `{ id, available, state, scopesCount, grantedRead,
    hasAdvancedDriveReadonly? }`. `available` is the built capability list of the service (`["read"]`, or `[]` for
    Chat); `scopesCount` is how many scopes Google granted for it; `grantedRead` is true only when the service is
    in an active state (`authenticated`, `connected` or `error`), read is built for it, and every read scope Solum
    asks for it is granted (or, for Drive, the advanced `drive.readonly` is). `hasAdvancedDriveReadonly` is present
    on Drive only and follows the stored granted scopes — the same flag that lifts the picked-file allowlist in
    slice 4c.
  - `picker` — `{ configured, appId, pickedCount }`: the Picker configuration view of slice 4a (never the API key)
    and how many files were picked in the Picker (the count only: no file id, name or body).
- Never in the answer: an OAuth token, a refresh token, the client secret, the Picker API key, the full account
  address, or a picked file's name, body or id.

## Tests

`packages/core/src/connectors/` has a fake Google server (`google.testServer.ts`: OAuth token, revoke, userinfo,
Gmail, People, Calendar, Drive, Docs, Sheets, Slides, Tasks, Forms and Meet endpoints on `127.0.0.1`) and tests for the catalog, the state machine, the store, the sign-in (PKCE, loopback
redirect, state check, decline, account identity, full granted scopes, already-granted), renewal, disconnect, restore clearing, Gmail
search and thread reading, bounds and every error path. The broker slice adds `connectionGrants.test.ts` (7 tests:
grant creation and least-privilege scopes, refusals for unbuilt capabilities and bad input, replacement and agent
isolation, enable/disable/revoke/revoke-all, no stored token or body, restore clearing, sync/export classification)
and `broker.test.ts` (14 tests: `connections_list` / `connections_request` / `connections_call` fail-closed decisions,
prompt-injection and `gmail.send` refusal, Gmail reads through the broker with provenance `mail`, masked accounts,
revocation during a call, and audit content safety). Slice 2b adds `packages/daemon/src/connectionGrants.test.ts`
(12 tests: the REST routes for granting, switching off and on, revoking and revoke-all, 400 on unbuilt and invalid
grants, the `user_direct` audit targets and no token or mail in the log, the three agent tools over HTTP and MCP:
list, ask, call through Gmail, grant checked on every call, agent isolation, invalid params and a provider refusal,
and the inbox token revocation, agent removal and permission take-back revoking every connection grant at once).
Slice 2c adds `packages/daemon/src/connectors.test.ts` (5 tests against a fake Google OAuth server: the catalog and
state with no token or secret in the answer, saving the client into `Credentials` only with 400 on bad input,
connecting Gmail through the consent address to `authenticated` with the broker reading the same connection and no
token exposed, turning a capability on and off with 400/404/409 refusals, and disconnect and client replacement
revoking the tokens at Google). Slice 3a adds `contacts.test.ts` (15 tests: the least-privilege `contacts.readonly`
consent, search/list/readContact parsing and bounds, the bounded note, `contacts` provenance refused by the execution
gate, bad inputs refused before any call, and the 429/5xx/404/403/401 paths) and `contactsAdapter.test.ts` (6 tests:
the adapter's read-only actions and input checks, the broker's fail-closed decisions for Contacts, contacts writes
refused by the grant store and broker, Contacts reads through the broker with provenance `contacts` and masked
accounts, and audit rows with no name, address, phone, note or token). Slice 3b adds `calendar.test.ts` (16 tests: the
least-privilege `calendar.events.readonly` + `calendar.calendarlist.readonly` consent, listCalendars/listEvents/getEvent
parsing and bounds, the bounded description and attendees, `calendar` provenance refused by the execution gate, bad
inputs refused before any call, and the 429/5xx/404/403/401 paths) and `calendarAdapter.test.ts` (6 tests: the
adapter's read-only actions and input checks, the broker's fail-closed decisions for Calendar, calendar writes refused
by the grant store and broker, Calendar reads through the broker with provenance `calendar` and masked accounts, and
audit rows with no title, description, attendee, location or token). Slice 3c adds `drive.test.ts` (21 tests: the
least-privilege `drive.file`-only consent, listFiles/getFileMetadata parsing and bounds, the bounded description,
owners and parents, Google Docs exported as text and Sheets as CSV, a small text file read as it is, the bounded text
and `truncated`/`textLength`, binary/folder/app files refused before any download, a large text file refused before
reading and a large export refused, a trashed file refused, `drive` provenance refused by the execution gate, bad
inputs refused before any call, and the 429/5xx/404/413/410/403/401 paths) and `driveAdapter.test.ts` (6 tests: the
adapter's read-only actions and input checks, the broker's fail-closed decisions for Drive, Drive writes refused by
the grant store and broker, Drive reads through the broker with provenance `drive` and masked accounts, and audit rows
with no file name, description, owner, text or token). Slice 3d adds `tasks.test.ts` (16 tests: the least-privilege
`tasks.readonly`-only consent, listTaskLists/listTasks/getTask parsing and bounds, the bounded notes with
`notesLength`/`notesTruncated`, the https web view link, empty notes treated as none, `tasks` provenance refused by
the execution gate, bad inputs refused before any call, and the 429/5xx/404/403/401 paths) and `tasksAdapter.test.ts`
(6 tests: the adapter's read-only actions and input checks, the broker's fail-closed decisions for Tasks, Tasks writes
refused by the grant store and broker, Tasks reads through the broker with provenance `tasks` and masked accounts, and
audit rows with no title, note, list name or token). Slice 3e adds `docs.test.ts` (15 tests: the least-privilege
`documents.readonly`-only consent, getDocument/getOutline parsing, paragraphs and table cells, the bounded text with
`textLength`/`truncated`, the bounded outline with 200 headings and 200 characters each, titles and subtitles skipped,
an empty document and a malformed structure read as no text, an answer larger than 4 MB refused, `docs` provenance
refused by the execution gate, bad inputs refused before any call, and the 429/5xx/404/413/403/401 paths) and
`docsAdapter.test.ts` (6 tests: the adapter's read-only actions and input checks, the broker's fail-closed decisions
for Docs, Docs writes refused by the grant store and broker, Docs reads through the broker with provenance `docs` and
masked accounts, and audit rows with no title, text or token). Slice 3f adds `sheets.test.ts` (19 tests: the
least-privilege `spreadsheets.readonly`-only consent, getSpreadsheetMetadata and readRange parsing and bounds, the
100-tab limit, row/column/character truncation with `truncated`, `UNFORMATTED_VALUE` and `FORMATTED_VALUE`, safe
cell cleanup, the 4 MB guard with 413, `sheets` provenance refused by the execution gate, bad inputs refused before
any call, and the 429/5xx/404/403/401 paths) and `sheetsAdapter.test.ts` (6 tests: the adapter's read-only actions
and input checks, the broker's fail-closed decisions for Sheets, Sheets writes refused by the grant store and broker,
Sheets reads through the broker with provenance `sheets` and masked accounts, and audit rows with no title, tab
name, cell, range or token). Slice 3g adds `slides.test.ts` (17 tests: the least-privilege
`presentations.readonly`-only consent, getPresentation and getSlide parsing — shapes, table cells, speaker notes
from the BODY placeholder only — bounds on slides and characters with `slidesTruncated`/`textTruncated`/`truncated`,
an empty or malformed presentation, the 4 MB guard with 413, `slides` provenance refused by the execution gate, bad
inputs refused before any call, and the 429/5xx/404/413/403/401 paths) and `slidesAdapter.test.ts` (6 tests: the
adapter's read-only actions and input checks, the broker's fail-closed decisions for Slides, Slides writes refused by
the grant store and broker, Slides reads through the broker with provenance `slides` and masked accounts, and audit
rows with no title, slide text, note or token). Slice 3h adds `pickedDriveFiles.test.ts` (7 tests: strict file-id
validation, name and MIME type normalization and bounds, idempotent picks, newest-first listing and removal, the
200-file cap with nothing dropped, restore clearing and disconnect clearing, and no body, token or account address in
the row or the database file) and `packages/daemon/src/drivePicker.test.ts` (5 tests: GET/POST/DELETE and DELETE-all
with the `X-Solum-Request: 1` 403 guard, 400 on bad input before auditing, 409 at the 200-file cap, `user_direct`
audit targets with no file name, id, body, token or account, and disconnect clearing the picks). Choosing files in the
browser has `drivePick.test.ts` (6 tests, against a stand-in for Google), a run through the managed HTTP routes in
`googleAccountHttp.test.ts`, and the card in `drivePickedFilesCard.test.tsx` and `googleAccountsPanel.test.tsx`. Slice 3i adds
`forms.test.ts` (19 tests: the least-privilege `forms.body.readonly` + `forms.responses.readonly`-only consent,
getForm parsing of every item kind, options, grid rows and required, listResponses parsing with normalized text
answers, the fields mask that never asks for a responder link or email, bounds on items and characters with
`itemsTruncated`/`truncated`, pageSize/pageToken and `nextPageToken`, malformed items and responses, the 4 MB guard
with 413, `forms` provenance refused by the execution gate, bad inputs refused before any call, and the
429/5xx/404/413/403/401 paths) and `formsAdapter.test.ts` (6 tests: the adapter's read-only actions and input checks,
the broker's fail-closed decisions for Forms, Forms writes refused by the grant store and broker, Forms reads through
the broker with provenance `forms` and masked accounts, and audit rows with no form title, question, answer,
respondent email or token). Slice 3j adds `meet.test.ts` (16 tests: the least-privilege `meetings.space.readonly`-only
consent, getSpace parsing by space id or meeting code with its config enums, phone access PIN and SIP access code
never asked for or kept, invalid link/code/enum dropped, listConferenceRecords parsing with `maxItems`,
pageSize/pageToken and `nextPageToken`, malformed records skipped, the fields mask with no participant, email,
recording or transcript, the 4 MB guard with 413, `meet` provenance refused by the execution gate, bad inputs refused
before any call, and the 429/5xx/404/413/403/401 paths) and `meetAdapter.test.ts` (6 tests: the adapter's read-only
actions and input checks, the broker's fail-closed decisions for Meet, Meet writes refused by the grant store and
broker, Meet reads through the broker with provenance `meet` and masked accounts, and audit rows with no meeting
code, link, PIN, SIP access code, participant email or token). Slice 5a adds
`packages/daemon/src/googleStatus.test.ts` (5 tests against the fake OAuth server: the unconnected summary with no
header and nothing audited, written or called at Google; all ten built services connected with their scopes counted,
read granted, the account masked and no token, secret or full address in the serialized answer; partial states —
`connected`, `error`, `needs_reauth` and a switched-off read capability — with `grantedRead` following the grant and
the active state; the Picker configuration, picked-file count only and the advanced `drive.readonly` flag through
connect, pick and disconnect; and the local request boundary refusing other websites and rebound hosts).

**Not verified:** no real Google account, client or Gmail API was used for this slice. Everything was tested against
the fake server only; the real-account check on the owner's machine is still to be done and recorded.

## Not in this slice

- The Connections screen: a Google card with a row per service and its state, the client form and the connect
  button; EN/KO/JA strings.
- The daemon: renewal in the background (a daily read that keeps `connected`), and one route to cancel a sign-in
  that waits (disconnect ends it too). Slice 2c has the account and service state, the client form, the connect and
  disconnect routes and the capability switches.
- Slice 2's UI: consent cards in Connections and Security, the grant list screen and its EN/KO/JA strings, the
  outbound receipt of #501. Slice 2b has the daemon routes and the `connections_list` / `connections_request` /
  `connections_call` tools over the agent inbox port (HTTP and MCP).
- Slice 3, the rest of the Google Workspace read surface and any write or send. Contacts
  read is done in slice 3a, Google Calendar read in slice 3b, Google Drive read in slice 3c (`drive.file` only),
  Google Tasks read in slice 3d (`tasks.readonly` only), Google Docs read in slice 3e (`documents.readonly` only),
  Google Sheets read in slice 3f (`spreadsheets.readonly` only), Google Slides read in slice 3g
  (`presentations.readonly` only), the Drive Picker's picked-file registry and daemon API in slice 3h,
  Google Forms read in slice 3i (`forms.body.readonly` + `forms.responses.readonly` only) and Google Meet read in
  slice 3j (`meetings.space.readonly` only); whole-Drive search (`drive.readonly`, `drive.metadata.readonly`), Contacts writes, other contacts, the
  Workspace directory, Calendar writes by agents, Drive writes, deleting and sharing, Docs
  writes, Sheets writes, Slides writes, Tasks writes by agents, Forms writes, Meet writes (creating or changing spaces, settings
  and ending a conference), Meet recordings and transcripts (in Drive) are not. Two-way sync of Google Calendar and Google Tasks is Solum's own ([calendar.md](calendar.md)).
