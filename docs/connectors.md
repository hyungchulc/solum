# Connectors and the Google account

Part of [#521](https://github.com/hyungchulc/solum/issues/521), slice 1 of
[docs/research/connector-catalog.md](research/connector-catalog.md). This page describes what exists today in
`packages/core/src/connectors/`: the connector registry, the state machine, the Google account (OAuth 2.0, PKCE,
loopback redirect, your own OAuth client) and **Gmail read-only**. There is no screen yet: the Connections card, the
daemon route and EN/KO/JA strings come in a following slice, so nothing user-visible has changed.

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
`drive.readonly` is the advanced choice).

### Google Workspace services and their scopes

One Google account connection, then a row per service and capability. Each service is requested and revoked on its
own; a new consent asks Google only for the scopes not granted yet (`include_granted_scopes=true`).

| Service | Read | Write / send | In this build |
| --- | --- | --- | --- |
| Gmail | `gmail.readonly` (restricted) | `gmail.compose` (restricted), `gmail.send` (sensitive) | **read** |
| Calendar | `calendar.events.readonly`, `calendar.calendarlist.readonly` | `calendar.events` | — (#143) |
| Drive | `drive.file` (non-sensitive); `drive.readonly` and `drive.metadata.readonly` advanced | `drive.file` | — |
| Docs | `documents.readonly` | `documents` | — |
| Sheets | `spreadsheets.readonly` | `spreadsheets` | — |
| Slides | `presentations.readonly` | `presentations` | — |
| Tasks | `tasks.readonly` | `tasks` | — (#144) |
| Contacts | `contacts.readonly`, `contacts.other.readonly`, `directory.readonly` | `contacts` | — |
| Chat | `chat.messages.readonly`, `chat.spaces.readonly`, `chat.memberships.readonly` | `chat.messages.create` | — |
| Meet | `meetings.space.readonly` | — | — |
| Forms | `forms.body.readonly`, `forms.responses.readonly` | `forms.body` | — |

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

## Connecting Google

The user brings their own Google OAuth client; Solum ships no client ID and no secret.

1. In Google Cloud, make a project of your own and enable the Gmail API.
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
`include_granted_scopes=true` and `prompt=consent` so that a refresh token is always issued. A callback with another
`state`, or a second one, is refused and changes nothing. A sign-in that waits can be cancelled, and a new one ends the
old one. If the scopes asked for are already granted, nothing is opened at Google at all.

## Tokens and renewals

- **Tokens stay in Solum.** The access token, refresh token, granted scopes and expiry times are one item in
  `Credentials` (`credentials-connectors/google-tokens`): the OS keychain on macOS, Secret Service on Linux desktops,
  a file only this account can read elsewhere and in tests. They are never in the database, a backup, an export or a
  log.
- **Renewal** happens in `GoogleConnection.accessToken()`: a minute before the access token ends, or on demand after a
  401 (`fresh: true`). Only one renewal runs at a time. A renewal that Google refuses for good (`invalid_grant`,
  `invalid_client`, `unauthorized_client`) deletes the tokens and moves the account and every service that was in use
  to `needs_reauth`. A renewal that only failed for now (a 5xx, an unreachable host) keeps the tokens and the state.
  A renewal that arrives after the user disconnected is thrown away and its new token revoked at Google.
- **Disconnect** (`disconnect`) deletes the tokens here first, moves the account and every service to `revoked`
  (scopes and switches cleared), and asks Google to revoke the refresh and access tokens. `revoked` is false when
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
- **`readThread(threadId, { maxChars, maxMessageChars })`** — the whole thread (`format=full`, at most 100 messages and
  4 MB of answer). Plain text is preferred over HTML; HTML is reduced to text without running or loading anything
  (`transfer/html.ts`, script/style/head dropped, a block element ends a line). A part with a file name or an
  attachment id is an attachment: name, MIME type and size only, never its content.
- **`readMessage(messageId)`** — one message, the same way.
- **Bounded excerpts.** At most 4,000 characters of one message (up to 50,000 when the caller asks) and at most 20,000
  of a thread (up to 200,000); a thread's budget is shared in order, later messages get what is left. A cut text says
  `truncated: true` and how many characters it had.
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

## Tests

`packages/core/src/connectors/` has a fake Google server (`google.testServer.ts`: OAuth token, revoke, userinfo and
Gmail endpoints on `127.0.0.1`) and tests for the catalog, the state machine, the store, the sign-in (PKCE, loopback
redirect, state check, decline, incremental scopes, already-granted), renewal, disconnect, restore clearing, Gmail
search and thread reading, bounds and every error path.

**Not verified:** no real Google account, client or Gmail API was used for this slice. Everything was tested against
the fake server only; the real-account check on the owner's machine is still to be done and recorded.

## Not in this slice

- The Connections screen: a Google card with a row per service and its state, the client form and the connect
  button; EN/KO/JA strings.
- The daemon: routes for the sign-in and the state, renewal in the background (a daily read that keeps `connected`).
- Slice 2, the shared-connection broker for cloud agents (`connections_list` / `connections_request` /
  `connections_call`, consent cards, receipts).
- Slice 3, the rest of the Google Workspace read surface (Drive with the picker, Docs, Sheets, Slides, Contacts) and
  any write or send.
