# Connector catalog and connections shared with cloud agents

Research for [#521](https://github.com/hyungchulc/solum/issues/521), including both owner follow-up comments of 2026-12-30. Checked against `main` at `a265a533` (2026-12-30). Sources were read on 2026-12-29 and 2026-12-30; see [Sources and their age](#sources-and-their-age).

A statement with a link or a file is a fact from there. **(I)** marks an inference, an estimate, or a design choice of this page. No provider account was used and no connector code was written for this slice.

## Recommendation

1. **Tier 1 is a short, curated list, not a 10,000-app directory.** One **Google Workspace family** (Gmail, Calendar, Drive, Docs, Sheets, Slides, Tasks, Contacts, and later Chat, Meet, Forms) over official Google OAuth 2.0 and REST APIs; the **Apple native** connectors on macOS (#143, #144, #489–#491), which count as connected only after a hands-on signed-in test on the owner's Mac; then **Slack, Notion, GitHub, Linear, Figma, Discord and Microsoft 365**. The long tail stays in the MCP client and Extensions (official MCP Registry) that Solum already has, not in hand-built code.
2. **No separate iOS-only connectors.** Solum has no iOS app (#158 is open on its own), and the owner said connectors differ by OS without planning an iOS-only track. Every connector in the catalog is cross-OS (web API or local desktop) or macOS-only with the limitation stated.
3. **Official APIs only.** No scraping, no private endpoints, no reverse-engineered clients. A service without an official user API (Google Keep for personal accounts, KakaoTalk, WeChat) is left out with the reason, not worked around.
4. **Solum is the credential broker for cloud agents.** Provider tokens stay in Solum (OS keychain, #168) and never reach an agent. An agent asks Solum for a connector operation through a declared capability handshake; Solum checks a per-agent, per-connector, time-bound grant, the approval rules of #188 (`a265a533`), and the outbound receipt of #501, then makes the call itself. When an agent asks for a connection that is not connected yet, Solum shows **the user** a connect card (agent, service, scope, until when) and runs its own OAuth. Each agent's own OAuth (Grok Bot plugin, Muse Custom Connector) stays as an explicit fallback and is shown as "connected outside Solum".
5. **First three PR slices:** (1) Google OAuth connection foundation with Gmail read-only; (2) the cloud-agent shared-connection broker, wired to that Gmail connector; (3) the rest of the Google Workspace read surface (Drive, Docs, Sheets, Slides, Contacts) with per-service toggles. See [Recommended next 3 PR slices](#recommended-next-3-pr-slices).

## What exists on `main` today

Verified in the code and docs at `a265a533`, 2026-12-30.

| Area | State on `main` | Where | Kind |
| --- | --- | --- | --- |
| iMessage | Answers in chosen chats through BlueBubbles Server on a Mac. BlueBubbles private API not needed | `packages/core/src/adapters/blueBubbles.ts`, `docs/channels.md` | Connected (answer-only) |
| Telegram | Answers in one private chat through the user's own bot | `adapters/telegram.ts` | Connected (answer-only) |
| Slack | Direct messages through the user's own app, Socket Mode. **Not tried with a real Slack workspace yet** | `adapters/slack.ts`, `docs/channels.md` | Partial (made-up Slack only) |
| WhatsApp | Not there | `docs/channels.md` | Missing |
| Calendars | `.ics` / `webcal:` feeds and CalDAV accounts (iCloud, Fastmail, Nextcloud), **read only**. No write, no Google Calendar OAuth, no EventKit. Never tried with a real server | `packages/core/src/calendar/`, #143 #397 | Partial |
| Reminders | Provider contract and two-way sync planner for `apple-reminders`, `caldav`, `google-tasks`, `microsoft-to-do`. Nothing talks to any provider, does I/O or sends | `packages/core/src/reminders/reminders.ts`, #144 | Contract only |
| Apple native | Open PR #358 adds permission status and a local access check for Contacts, Calendar, Reminders and Location, and nothing else: no contact, event, reminder, message or mail is read. Mail, Messages, Notes and Photos are "not connected" | PR #358 `docs/apple-connections.md` | Partial, unmerged |
| Imports (not live connections) | Obsidian, Notion export (HTML or Markdown+CSV), Markdown folders, Reprise, ChatGPT/Claude chat exports | `docs/notes-import-export.md` | Import only |
| Notion live | Nothing beyond the export import (#277 is the full migration path) | `packages/core/src/transfer/` | Missing |
| Google Workspace | No Gmail, Drive, Docs, Sheets, Slides, Contacts or Google Tasks code. "Google" appears only in the reminders contract and some shell/CLI path lists | grep of `packages/core/src` | Missing |
| MCP client and OAuth | MCP client, OAuth 2.1 with PKCE and discovery (DCR, client metadata, resource indicator), accounts in keychain (#164, #207) | `adapters/mcpOauth.ts`, `mcpAccounts.ts`, `mcpSession.ts` | Connected |
| MCP servers | 2026-07-28 tools/resources/prompts, `subscriptions/listen`, OAuth sign-in; the user's own MCP servers as chat tools | `docs/security.md`, #163, #164 | Connected |
| Extensions | Install an MCP server once from the official MCP Registry; Skills for every CLI | `docs` / README, #183 | Partial |
| Cloud agents | Agent inbox on its own port (47823) with a per-agent 256-bit token (only SHA-256 kept), HTTP + MCP, user-opened tunnel (#199, #280). Grok Bot MCP config and Tailscale SSH bridge hint; generic MCP/webhook agent | `adapters/agentInbox.ts`, `docs/integrations/agent-inbox.md` | Connected for tasks, not for connections |
| Secrets | Messengers and MCP secrets in the OS keychain on macOS (`com.solum.credentials` via `/usr/bin/security`), Secret Service on Linux, file fallback. Not in the database, backups or exports | `security/keychain.ts`, `security/credentials.ts`, #168 | Connected |
| Permissions and approvals | Permissions center (#188, merged as `a265a533`). A grant store with `once` / `always` / `deny` per subject and capability (`connector` is already a subject kind), a screen and an audit log. **Nothing in the app asks this store yet.** Agent changes over MCP (`db_create_record`, `scheduler_run`, `settings_update`) now wait for a yes bound to what was shown. Outside actions always fall through to `ask` | `security/permissions.ts`, `docs/permissions.md` | Partial (store + approvals; no connector uses it) |
| Provenance gate and outbound receipts | External content is untrusted data and cannot authorize an action. "What leaves your computer" list under Usage. #501 (outbound receipts) is open | `security/provenanceGate.ts`, `docs/security.md` | Connected / #501 open |
| Web lookup | Chat option that lets Claude or Codex search the web. Not a connector; no provider key of Solum's | README | Built on CLIs |

So "connectors" today means: three answer-only messengers, one read-only calendar path, one reminder contract, and MCP servers. There is no general connector layer (OAuth accounts per service, scope registry, connector state machine) and nothing shares a connection with another agent.

## What other catalogs look like

Counts are the vendor's own claim unless it says otherwise. "MCP" means the service also has a remote Model Context Protocol server that Solum's MCP client could add today.

| Catalog | Size | Auth and token model | What Solum can take from it |
| --- | --- | --- | --- |
| **Grok Bot** (xAI) | Its public plugin marketplace shows **945 plugins** (page read 2026-12-30). Its help pages describe first-party Gmail, Google Calendar, Google Drive, Google Sheets, Google Docs, Slack, Notion and more; a third-party tracker counted about 25 app connectors confirmed in the official changelog (October 2026, updated December 2026) | User OAuth finished in the browser. **"OAuth tokens are held on Grok Build's connector backend, and the Bot invokes tools without receiving them."** Connections are account-wide, one account per app (Gmail cannot hold personal and work at once). Custom connectors: remote HTTPS (OAuth 2.1 + PKCE, DCR or client ID/secret, CIMD, static bearer) and stdio on the bot's cloud computer; browser as fallback | The shape of the catalog (curated first-party + custom MCP + browser fallback) and the **broker** token model, which is the same one this page recommends |
| **ChatGPT / Codex** (OpenAI) | Connectors were renamed Apps (Dec 2025) and **Plugins** (2026-07-09). Covers Google Workspace, Microsoft 365, GitHub, Dropbox, Slack, Box, Salesforce, Zendesk, Notion, Atlassian and more; Zapier put the count near 1,500 (Aug 2026, third-party) | Per-app authorization; a plugin bundles apps and skills; availability depends on plan, region, workspace, role | Plugin = bundle of skills + connected app; the app remains the connection |
| **Claude** (Anthropic) | A Connectors Directory of verified and community MCP servers, one catalog across claude.ai, Desktop, mobile, Claude Code and Cowork. Directory entries state read/write capabilities; org owners can block write actions (e.g. read mail, never send) | MCP OAuth; each person authenticates individually; read/write restriction per connector for a whole organization | Read/write/send shown per connector and enforceable separately; directory verification is not a security audit |
| **Composio** | **2,000+ apps** on its site; its docs list **2,580 toolkits** (read 2026-12-30). Instant tools (1,500+) need no account | Managed OAuth apps by Composio, or API key; tools through MCP or direct API | A hosted broker exists and is bought by teams that do not want to hold OAuth themselves; Solum's version is local |
| **Zapier** | **10,000+ apps, 90,000+ triggers and actions** (docs updated 2026-12-09); MCP reaches 230+ AI tools; SDK exposes raw API of 3,000+ apps | Zapier holds the logins; granular permissions per member | Breadth comes from a hosted broker plus an HTTP fallback, not from every action being hand-built |
| **n8n** | "2,000+ integrations" on its site; a third-party count read 2,192 in September 2026 (built-in, community nodes and MCP servers together) | Credentials per node, set up by the user | The HTTP Request node is the escape hatch; most nodes are wrappers the user configures |
| **Official MCP Registry** | Independent counters on 2026-12-29: about **111,000 listed / 109,000 active** servers (MCPProbe), 110,682 (Datacensus); about 73% offer a remote endpoint. Registry is in preview; counts are metadata, not a quality or safety measure | MCP authorization: OAuth 2.1, protected resource metadata (RFC 9728), client ID metadata documents; DCR deprecated in 2026-07-28 | This is Solum's long tail. Extensions already installs from it |

What follows for Solum (I):

- Nobody builds breadth by hand. Grok Bot ships a few dozen curated connectors and lets MCP, custom connectors and the browser carry the rest. Solum should curate about 12–20 tier-1 connectors and route everything else through the MCP client and Extensions, which already exist.
- The most capable assistants keep **provider tokens on a backend the model cannot read** (Grok Bot says so plainly; Zapier and Composio work the same way). Handing tokens to the agent is the outlier.
- Counts are marketing; what decides a connector is action coverage, auth type, who maintains it, and whether it is truthful about read/write. Each row in the catalog below therefore records: actions, auth and scopes, OS, and whether it can be shared with a cloud agent.

## Common rules for every connector

Proposed for all tiers; the first implementation slice should build these once in `@solum/core`, not per connector.

- **States, never a fake badge.** `discovered` → `configured` (an OAuth client or token saved, not yet checked) → `authenticated` (token exchange or first call succeeded) → `connected` (a successful read or write within the sync interval) → `error` (with the provider's reason) / `needs reauth` / `revoked`. An OS permission granted (Apple) is not `connected`; the owner's follow-up says so explicitly.
- **Read, write and send are separate capabilities.** The consent asks for read first. Write and send are separate scopes turned on by the user, and every send or destructive write is an outside action under #188: it asks for that exact call and is never `user_direct`.
- **Secrets stay in Solum.** OAuth tokens and refresh tokens go to the keychain (#168) through `Credentials`, never to the database, the API, backups, exports or logs. Refresh happens in `solumd`. Disconnect deletes the keychain item. After a restore on another computer the connector is off and asks again (same rule as calendars and messengers).
- **Data from a connector is untrusted.** Mail, messages, documents and calendar text carry provenance (`mail`, `message`, `web`, or a new `connector` tag) and cannot authorize an action. This is the existing provenance gate.
- **Polling first; push later.** Solum is local-first with no public server, so provider webhooks (Gmail Pub/Sub, Calendar channels, Slack Events API) are out for now. Sync uses each API's incremental cursor where it has one (Gmail `historyId`, Drive `changes` page token, Calendar `syncToken`, Notion/Linear cursors) with exponential backoff, `Retry-After`, and a cap on stored items.
- **Least-privilege scopes.** Each connector lists the narrowest scopes in its row. Only the scopes the user turned on are requested, one service at a time (Google supports incremental authorization, so adding Drive later does not re-ask Gmail).
- **Rate limits and quotas are per connector**, enforced before the call; 429 or 529 is waited out as the provider says.
- **Removal is complete.** Disconnect stops sync and revokes at the provider where the provider has a revocation endpoint (Google, Slack, Figma, Notion, Microsoft). Solum does not keep a copy of what it fetched unless it was imported into a record, which follows the record's trash and export rules.
- **Every leave is listed.** A brokered call that sends or changes something, and every task handed to an agent, is recorded in "What leaves your computer" before it goes (#501).
- **Not a model provider.** The CLI-first rule for models (a model runs through its own installed CLI and login; Solum reads no CLI token) is untouched. A connector here is a service the user authorizes for their own data, with its own OAuth scopes, not a way to reach a model.

## Tier 1 — build first

### 1. Google Workspace family (cross-OS, official OAuth 2.0)

Owner follow-up (2026-12-30): "Whatever the Google integrations are, I'd like all of them to be connectable." Google is a first-class family: **one Google account connection**, then a row per service and per capability (read / write / send), each requested and revoked on its own. Calendar two-way stays in #143 and Tasks in #144; this catalog covers the rest of the family and the shared foundation they use.

**Two official routes exist in 2026:**

| | Route A — Google REST APIs directly (recommended) | Route B — Google's official Workspace remote MCP servers |
| --- | --- | --- |
| What it is | Solum calls `gmail.googleapis.com`, `www.googleapis.com/calendar/v3`, `www.googleapis.com/drive/v3`, `docs.googleapis.com`, `sheets.googleapis.com`, `slides.googleapis.com`, `tasks.googleapis.com`, `people.googleapis.com`, etc. with the user's OAuth token | Google runs nine generally available remote MCP servers: Gmail `gmailmcp.googleapis.com/mcp/v1` (30 tools), Drive 18, Docs 2, Sheets 9, Slides 4, Calendar 9, Chat 14, Tasks 12, People `people.googleapis.com/mcp/v1` 3; plus a `/v1self` endpoint for hosts without form elicitation. Classroom and Universal Search are Developer Preview. Docs updated 2026-12-17/18 |
| Auth | OAuth 2.0 authorization code + PKCE, loopback redirect on `127.0.0.1`. Google's **Personal mode** OAuth client "works only for your Google Account and doesn't require app verification or separate OAuth consent screen setup" | Same OAuth 2.0, but the OAuth client is created in a Google Cloud project and the user must enable `*mcp.googleapis.com` services (or use Google's Personal-mode quick setup) |
| Fit with Solum | Full control of scopes, cursors, bounded excerpts, local import into records, per-service toggles; the broker can wrap each operation; tests against a fake server are straightforward | Fastest breadth (especially Chat, Meet, Forms); Google maintains the tools; but every action becomes a tool call through Google's server, the token sits in Solum's MCP OAuth account, and most tools assume a hosted MCP host with elicitation |
| Verdict | **Foundation for the family** (Gmail, Calendar, Drive, Docs, Sheets, Slides, Tasks, People) | Worth a one-day spike as an optional "connect through Google's MCP server" route for the long tail, not as the base |

**Services and scopes** (Google's own scope tables, read 2026-12-30; Restricted scopes need Google's restricted-scope verification for an app the public uses, sensitive scopes need review, linkable scopes need only basic verification):

| Service | Read (least privilege first) | Write / send | Notes |
| --- | --- | --- | --- |
| **Gmail** (API v1) | `gmail.readonly` (restricted) — or `gmail.metadata` (restricted, headers and labels only, no body) | Drafts: `gmail.compose` (restricted). Send: `gmail.send` (sensitive), only after the user turns sending on. Labels: `gmail.labels` (non-sensitive). Do **not** request `https://mail.google.com/` (permanent delete) | Owner's "draft, review, then send" pattern matches Gmail's own model. Search, read thread, bounded excerpts; send is an outside action per call |
| **Google Calendar** (API v3) | `calendar.events.readonly` + `calendar.calendarlist.readonly`; free/busy via `calendar.freebusy` | `calendar.events` (view and edit events) | Two-way sync lives in #143. Polling with `syncToken` |
| **Google Drive** (API v3) | `drive.file` (**non-sensitive**: only files the user opens with Solum's Picker or that Solum creates; cannot search the whole Drive). Whole-Drive search needs `drive.readonly` (restricted); metadata only: `drive.metadata.readonly` (restricted) | `drive.file` covers Solum-created or picked files | Owner decision below: start with `drive.file` + Picker; offer `drive.readonly` only as an explicit advanced choice |
| **Google Docs** (API v1) | `documents.readonly` (sensitive) or `drive.file` | `documents` (sensitive) or `drive.file` | Read content by document id; list/search comes from Drive |
| **Google Sheets** (API v4) | `spreadsheets.readonly` (sensitive) or `drive.file` | `spreadsheets` (sensitive) or `drive.file` | Scopes apply to a whole spreadsheet, not one tab |
| **Google Slides** (API v1) | `presentations.readonly` (sensitive) or `drive.file` | `presentations` (sensitive) or `drive.file` | Read only the first slice |
| **Google Tasks** (API v1) | `tasks.readonly` (sensitive) | `tasks` | Lives in #144 for two-way sync. No push; the API has only `tasklists` and `tasks`; polling only |
| **Contacts** (People API v1) | `contacts.readonly`; work directory `directory.readonly`; "other contacts" `contacts.other.readonly`; basic profile `userinfo.profile`, `userinfo.email` | `contacts` | For recipient disambiguation, never a bulk export to a model |
| **Google Chat** (Chat API v1) | `chat.messages.readonly`, `chat.spaces.readonly`, `chat.memberships.readonly` | `chat.messages.create` etc. need a configured Chat app | Tier 1.5: after the eight above, or through Route B |
| **Google Meet** (REST API v2) | `meetings.space.readonly` (sensitive); recordings and transcripts sit in Drive (`drive.meet.readonly`, restricted) | — | Read meeting metadata; could feed meeting records. Later |
| **Google Forms** (API v1) | `forms.body.readonly`, `forms.responses.readonly` | `forms.body` | Later |
| **Google Keep** | **Not available.** The Keep API is enterprise-only (service accounts in a Workspace domain), with no consumer API. No unofficial `gkeepapi` client will be used | — | Left out; stated plainly in Connections |
| **Google Classroom / Universal Search** | Developer Preview Program only | — | Deferred until Google makes them generally available |

Notes (I):

- **OAuth client.** Two options for the client that talks to Google: (i) each user creates their own client in Google Cloud ("Personal mode"; Google's docs say it needs no verification for that user's own account), which fits a local-first app with no server and no secret to ship; or (ii) Solum publishes its own OAuth client, which for restricted scopes (Gmail read, Drive read) requires Google verification and, if data is stored or transmitted beyond the local computer, a security assessment. Recommendation: (i) first, (ii) later if the owner wants one-click setup.
- **Sync tokens are better than webhooks here.** All of these APIs have incremental cursors except Tasks. That keeps Solum serverless.
- **Google's Workspace CLI `gwscli`** is an official fallback for services without a clean API path, but it would mean running a CLI with the user's login; not part of this design.

### 2. Apple native (macOS only; hands-on verification required)

Owner follow-up (2026-12-30): each Apple connector needs **an actual signed-in test on the owner's hardware before it is called connected** — real OS permission prompts, real iCloud account state, and the unavailable/denied states exercised for real, not inferred from code or fixtures.

| Connector | Issue | What exists on `main` | Supported local interface | Must be verified on hardware before "connected" |
| --- | --- | --- | --- | --- |
| Calendar | #143 | Contract + CalDAV/ICS read only. PR #358 adds EventKit full-access status and a calendar count | EventKit (`requestFullAccessToEvents`, macOS 14+ API) | Allow / Deny / write-only (older API) prompt; iCloud calendars present; revoked in System Settings; real event round trip; two-way write and conflict rule |
| Reminders | #144 | Contract + planner only. PR #358 adds EventKit reminders status and a list count | EventKit reminders full access | Same prompt matrix; iCloud reminder lists; completed state round trip |
| Contacts | #490 | PR #358 adds `CNContactStore` status and an authorized container count | Contacts framework | Duplicates, limited/denied/revoked, minimal fields only, no protected notes field, no writes without separate approval |
| Location | #490 | PR #358 adds Core Location status and a permission request (no location acquired) | Core Location, one-shot foreground only | Denied / approximate / precise / stale; no background tracking, no stored history by default |
| Apple Mail | #489 | Not connected | No modern API for reading Mail's mailbox. Only an Apple Events (Automation) route to Mail.app, which needs the user's per-automation consent; no database reads | Decide whether the Apple Events route is acceptable; verify the prompt and what it exposes; otherwise offer an IMAP/OAuth mailbox instead |
| Messages | #489 | Not connected. BlueBubbles (iMessage) is a separate, already-built path on a Mac and must not be merged into this tile | No supported API for reading a person's Messages history. Direct `chat.db` reads (Full Disk Access) are refused | Do not ship without a supported route; keep BlueBubbles separate |
| Apple Notes | #491 | Not connected | Apple Events to Notes.app, or the export/import fallback. No private database | Read scope, attachments, Unicode names, duplicate import, revocation |
| Photos | — | Not connected | PhotoKit (if ever needed) | Not in scope for #521; listed as not connected in PR #358 |

PR #358 is a foundation only: it returns permission enums and counts, never content, and its doc says OS prompts were not executed in automated tests. The catalog treats every Apple row as **not connected** until the hardware run is recorded. Apple connectors are local-only: if shared with a cloud agent at all, only through the Solum broker while the Mac is awake and the OS grant holds; the OS grants the permission to the Solum app, never to an agent.

### 3. Cross-OS connectors (Tier 1)

All are web APIs that work on macOS, Windows and Linux. "Share" = can be used by a cloud agent under the broker model in the next section.

| Connector | What it does (R/W/S) | Auth and least-privilege scopes | Share | Existing issue / next issue | Rough effort (I) |
| --- | --- | --- | --- | --- | --- |
| **Slack** | Today: answer DMs. Expand to search/read allowed channels and send as the user or the app; **not tried on a real workspace yet** | Channel app (bot token `xoxb-`, app token `xapp-`, Socket Mode) stays for answering: `im:history`, `im:read`, `chat:write`. User-token connector for reading/search: `channels:history`, `groups:history`, `im:history`, `mpim:history`, `channels:read`, `groups:read`, `users:read`, `search:read.*`, `files:read`; send `chat:write`. Slack's official MCP server `https://mcp.slack.com/mcp` uses user tokens, needs a registered Slack app, no DCR | Broker only | Expand channel work (#17 closed); new issue "Slack connector beyond DMs" | 2 days |
| **Notion** | Search and read pages/databases, create/update pages; import stays #277 | OAuth integration with capabilities **read content / insert content / update content** (chosen on the connection; page picker at consent). Official MCP `https://mcp.notion.com/mcp` (Streamable HTTP, retiring SSE 2027-02-23). Rate limits 180 req/min (600 on Business/Enterprise) | Broker only | #277 (migration); new issue "Notion live connection" | 1–2 days (REST or MCP) |
| **GitHub** | Read repos, issues, PRs; comment/open issues; notifications | OAuth App or GitHub App (fine-grained) — read scopes first, write by separate consent. Official remote MCP `https://api.githubcopilot.com/mcp/` with per-toolset URLs (`/x/issues`, `/x/pull_requests`, `/x/repos`, …) and `/readonly` variants; OAuth or PAT | Broker only | New issue "GitHub connector" | 1–2 days |
| **Linear** | Search/read issues, projects, comments; create/update | OAuth 2.1 (DCR) with `read` scope for read-only; API key with Read-only permission as fallback. Official MCP `https://mcp.linear.app/mcp`, read-only at `/mcp/readonly` | Broker only | New issue "Linear connector" | 1 day |
| **Figma** | Read design files (components, variables, layout); comment; write canvas needs a Full seat | OAuth with scope `mcp:connect`; official remote MCP `https://mcp.figma.com/mcp` (hosted, DCR) or desktop Dev Mode server. Only clients listed in Figma's MCP catalog may connect — new clients join a waitlist | Broker only | New issue "Figma connector" | 1–2 days |
| **Discord** | Read servers/channels/DMs the user can see; send messages as a bot or user | Bot token (Bot API, `MESSAGE_CONTENT` is a privileged intent; review above 10,000 users since 2026-06-10) or OAuth2 user token (`identify`, `guilds`). No official MCP server confirmed on Discord's own docs | Broker only | New issue "Discord connector" | 2–3 days |
| **Microsoft 365** | Outlook Mail, Outlook Calendar, OneDrive, To Do, Teams | Microsoft Graph, OAuth 2.0 via Entra ID; delegated scopes `Mail.Read` / `Mail.Send`, `Calendars.ReadWrite`, `Files.ReadWrite`, `Tasks.ReadWrite`, `Chat.ReadWrite`; organizations may need admin consent. Microsoft's Work IQ MCP is one generic endpoint (preview); workload MCP servers (Mail, Calendar, OneDrive, Teams…) are marked legacy/test | Broker only | Calendar/To Do already named in #143/#144; new issue "Microsoft 365 family connection" | 4–6 days |

## Tier 2 — after Tier 1 is verified

| Connector | Why it waits | Auth sketch |
| --- | --- | --- |
| Jira / Confluence (Atlassian) | Work software, smaller user base here | OAuth 2.0 (3LO); official MCP `https://mcp.atlassian.com/v2/mcp` |
| Asana, Trello, monday.com | Task boards; #144 already covers personal tasks | OAuth 2.0 / API tokens |
| HubSpot, Salesforce, Zoho CRM | CRM | OAuth 2.0; Salesforce also has a beta MCP server |
| Stripe, QuickBooks, Xero | Money data; read-only first; nothing that pays | Restricted API keys / OAuth |
| Shopify | Shop operations | OAuth |
| Dropbox, Box | Files, overlaps Drive | OAuth; Dropbox and Box both keep their own logins |
| Canva, Glean | Docs and search; Grok Bot has them | OAuth; Glean via its MCP URL |
| Sentry, Vercel, PostHog | Developer tools with official remote MCP servers | OAuth |
| X | Paid X API tiers; reading DMs needs a paid plan | OAuth 2.0 with paid access |
| Google Chat / Meet / Forms | Google family, but more setup (Chat app, Meet in Drive) | Google OAuth (above) or Google's MCP servers (Route B) |
| WhatsApp | Cloud API only, business account and phone number, per-message pricing (service messages charged since 2026-10-01), 24-hour customer service window and templates. Big onboarding for one channel | Meta business OAuth, phone number id, app secret |
| Web search / read-a-page provider | Today "Look it up on the web" works through Claude/Codex. A direct provider key (Brave Search, Exa, Tavily) would be a tool, not an OAuth connector | API key in keychain |
| Apple Shortcuts | Not a service; a local bridge that can run user-built shortcuts (e.g. HomeKit, Focus) through `shortcuts run` | Local only, macOS |
| Local folders and clipboard | Already covered by memory folder connection, imports and app plugins; not an OAuth connector | — |

## Tier 3 — deferred or refused

| Item | Verdict | Reason |
| --- | --- | --- |
| Separate iOS-only connectors (HealthKit, iOS-only apps) | **Refused** | Owner constraint (2026-12-30); no iOS app (#158 open separately); connectors differ by OS and the shared ones are preferred |
| Google Keep for personal accounts | Refused | No consumer API; the Keep API is enterprise/service-account only; the community route uses a full-account "master token" on a private API |
| Scraping or reverse-engineered endpoints (Instagram, LinkedIn, KakaoTalk, WeChat, WhatsApp unofficial clients) | Refused | Owner: no scraping or unofficial endpoints; violates terms and breaks on any change |
| Reading Apple Messages via `chat.db` (Full Disk Access) or Apple Mail's database | Refused | Private data stores, not supported interfaces; #489 says so |
| Banking, brokerage and crypto trading (Robinhood, Coinbase, banks) | Deferred | Money-moving connectors; no official personal-use API in most markets; outside Solum's scope |
| Browser-cookie import or browser automation as a connector | Not a connector | A computer-use tool, not an OAuth connection; the cloud agent may use its own browser |
| Apple Watch, Android-only services | Deferred | No platform to run them on |

## OS matrix

| Connector family | macOS | Windows | Linux | iOS-only variant |
| --- | --- | --- | --- | --- |
| Google Workspace family | Yes (web) | Yes | Yes | — |
| Slack, Notion, GitHub, Linear, Figma, Discord, Microsoft 365 | Yes | Yes | Yes | — |
| Apple native (Calendar, Reminders, Contacts, Location, Mail, Messages, Notes) | Yes (native frameworks; Mail/Messages/Notes need route decisions) | No | No | **No** (not planned) |
| BlueBubbles iMessage | Yes (needs a Mac that stays on) | Through a Mac on the network | Same | — |
| Telegram | Yes (bot API) | Yes | Yes | — |
| Calendars (ICS, CalDAV) | Yes | Yes | Yes | — |
| WhatsApp | Yes (Cloud API) | Yes | Yes | — |
| MCP servers (long tail) | Yes | Yes | Yes | — |

## Shared connections with cloud agents

### What the owner asked

> "If I connect something in Solum, I'd like cloud agents to have it too automatically → then cloud agents might ask those apps to log in, or something like that."

Two needs sit in that sentence:

1. **A connection authorized once in Solum is discoverable and usable by connected cloud agents** (Grok Bot VM, Muse, Pickle, a custom agent, #18/#199/#487) through a declared capability handshake — not by copying tokens.
2. **An agent may find it needs an app that is not connected.** Today that turns into "log in to this app". In Solum it should become a request the user sees and answers, not a credential the agent collects.

The second owner comment (2026-12-30) sets the direction: broker first; explicit consent showing which agent, which service, which scope and until when; revoking a connection or an agent's capability stops its access at once; no silent credential sharing; per-agent revocation; local-only and private restrictions apply before anything is retrieved or shared; shared discovery does not mean every agent gets all data or write rights.

### The three models

| | (a) Solum as credential broker **(recommended)** | (b) Scoped delegated token per agent | (c) Each agent logs in itself |
| --- | --- | --- | --- |
| Where the provider token lives | Only in Solum's keychain (#168) | Solum mints a token; or the provider's token itself is handed over | In the agent's cloud (Grok Bot backend, Muse credential store, Pickle vault) |
| What the agent holds | Its Solum agent token (exists today for the inbox: 256 bits, only SHA-256 kept) and no provider secret | A token — either a Solum-issued capability token, or (bad) the provider's access/refresh token | Its own provider OAuth token |
| Provider coverage | Any provider Solum can call; one integration serves every agent | Provider-side downscoping / token exchange (RFC 8693) exists mainly for enterprise identity (Entra on-behalf-of, Google Cloud service accounts); consumer Gmail/Slack/Notion/GitHub do not issue per-agent tokens to a third party | Any provider that supports agent-specific OAuth — varies by agent (Grok Bot plugins, Muse Custom Connectors); Pickle has no user-facing MCP setting (#18) |
| Consent UX | One Solum screen: agent (the token's user-given label), service, scopes in words, TTL; already-connected services show a permission card; not-connected ones show a **Connect** card | Same consent needed to mint; plus token handling on the agent side | The user repeats OAuth per agent; Solum does not see or control it |
| Revocation | One place, effective on the next request (and before the provider call); disconnect or restore cuts all | Revoke the capability token; if the provider token was handed over, it survives until provider-side revoke — the dangerous case | Solum cannot revoke; the user must go to each agent |
| Audit and receipts | Solum records grant, use, deny (#188 log) and every outbound effect (#501 receipt, "What leaves your computer") | Same if issued by Solum; lost if the agent holds the provider token | None in Solum |
| Mac asleep / offline | Solum's host must be reachable (the same tunnel the inbox uses today) | Same | Agent works in its own cloud |
| Stands with MCP rules | Yes: Solum's own API is the resource server; provider tokens are never accepted by another server nor forwarded (MCP forbids token passthrough) | Only if the token's audience is Solum (RFC 8707). Handing the provider token to another agent is the MCP "token passthrough" anti-pattern | N/A |
| Precedent | Grok Bot: "OAuth tokens are held on Grok Build's connector backend, and the Bot invokes tools without receiving them"; Zapier and Composio broker too | Rare in consumer tools | Grok Bot custom connectors, Muse Custom Connector |

**Decision: (a).** Model (b) is kept only as the wire form of (a) — a Solum-issued, audience-bound, per-agent capability token for Solum's own broker API — which is the same security model. Model (c) is allowed as an explicit fallback for a service where the provider lets only the agent log in, and Solum then shows "Connected outside Solum — Solum cannot read or revoke this login".

Why (a) is also what the existing security model already expects:

- **MCP token passthrough.** The MCP security guidance says a server MUST NOT accept tokens it did not issue and calls forwarding a client's token to a downstream API an anti-pattern (confused deputy, audience confusion, no audit attribution). A Solum broker that calls Google itself with its own keychain token is the compliant shape.
- **#188 already says a name proves nothing.** Over the loopback MCP port any program can call itself any name, so a standing grant cannot be tied to identity there. The inbox (#199) is different: each cloud agent has a random 256-bit token stored only as SHA-256, so **the inbox token is the one real agent identity Solum has**. Broker grants therefore attach to an inbox agent, not to a self-reported name.
- **#188 already forbids standing yes for outside actions.** Reads can be granted for a time; send, post, delete and pay stay per exact call. That fits a broker that decides at call time.

### The handshake (proposed)

The broker rides on the agent inbox that already exists (port 47823, its own MCP endpoint and HTTP routes, a token per agent, off until the user opens it). Nothing from the app's `/api` or the memory MCP port becomes reachable through the tunnel.

```
Cloud agent            Solum (broker)           User                 Provider
    | connections_list ----->|                                        |
    |<-- descriptors --------|                                        |
    | connections_request -->|-- card: agent, service, scope, TTL --->|
    |                        |<------------------------ yes ----------|
    |                        |-- OAuth, if not connected ------------>|
    |                        |<-- token goes to the keychain ---------|
    |<-- grant, no token ----|                                        |
    | connections_call ----->|-- token? grant? scope? gate? --------->|
    |                        |----------------- API call ----------->|
    |<-- bounded result -----|-- permission log + receipt ----------->|
```

1. **Discover.** `connections_list` (MCP tool and `GET /v1/connections`) returns, for this agent only: connector id, service and account label (masked e-mail), the capabilities this agent holds on it (read / write / send), granted scopes in words, expiry, state (`authenticated`, `needs reauth`, `revoked`), and services connected in Solum that this agent could ask for. Never tokens, never another agent's grants.
2. **Ask.** `connections_request {connector, operations, reason, ttl}`.
   - Service **not connected in Solum**: Solum raises a connect card in Connections and Security (and a notice) naming the agent (its label chosen by the user when the token was made), the service, the scopes, and how long. A yes starts Solum's own OAuth in the browser; on success the grant is made for those scopes. This is the "cloud agents might ask those apps to log in" half: the user logs in **to Solum**, once, and the agent never sees the login.
   - Service connected but **not yet granted to this agent**: a permission card like #188's agent asks — Allow once / Allow for 24 hours (read only) / Do not allow. The yes is bound to a digest of what was shown (agent, connector, scopes, TTL), as in #188; any change asks again. Limits mirror #188: 1 hour to answer, bounded pending asks per agent and in total.
3. **Use.** `connections_call {connector, operation, input}` (or namespaced MCP tools per operation). Every call checks, in order: token still valid and not revoked; grant active and not expired; operation inside the grant; workspace unchanged (`X-Solum-Workspace` / workspace key); local-only or private mode allows it; the request is agent content, hence untrusted, so a mail body that says "send this to X" cannot authorize a send; for write and send, the exact call is shown and waits for the user's yes (never `user_direct`); rate limit and quota; receipt written before leaving (#501). An uncertain outcome is recorded as uncertain and never replayed automatically.
4. **Revoke.** Revoking one grant, one agent token, disconnecting the connection, switching off MCP, or a restore cuts access at the next request and again right before the provider call (the same double check the inbox and MCP switches already use). Pending asks are cancelled. A restore clears broker grants and pending asks, like `restorePermissions` clears rules today.
5. **Results are data.** What comes back is marked as external content, is not written into records or memory by itself, and is not a `user_direct` instruction.

### Per-connector shareability

| Connector | Shareable with cloud agents? | Model | What an agent may do with a grant | Limits |
| --- | --- | --- | --- | --- |
| Google Workspace family | Yes | Broker only | Read with a time-bound grant; drafts with approval; send, label, edit are per exact call | Bounded by the scopes the user actually granted in Solum; an agent can never exceed them |
| Apple native (macOS) | Yes, once hardware-verified | Broker only | Read a chosen window with a time-bound grant; Mail/Messages send per exact call | Only while the Mac is on and the OS grant holds; the OS permission belongs to Solum, not the agent |
| Messengers (Slack, Telegram, iMessage) | Yes for reading/messaging where the connector supports it | Broker only | Read: time-bound; send: per exact call | Answer-only channel behaviour stays for inbound; no standing send |
| Notion, GitHub, Linear, Figma, Discord, Microsoft 365 | Yes | Broker only | Same read/write/send split | Same |
| Calendars (ICS, CalDAV) | Yes, read only | Broker only | Read events | Nothing to write yet |
| Reminders contract | Later | Broker only | Same as the provider behind it | No provider yet |
| User-added MCP servers (Tools for chat, Extensions) | No | — | Not shared by Solum | Each agent connects to them itself; they are not connections Solum holds |
| Agent inbox tasks | Unchanged | Task model | Tasks can name operations; credentials never travel in task text | Existing inbox limits |
| Passwords and saved logins | Never | — | Not exposed | Solum keeps saved logins for its own use and does not hand them to agents |

### Security boundaries this design keeps

- **Provider tokens never leave Solum.** Not to agents, not in results, not in logs, exports or backups; keychain only (#168).
- **Identity is the inbox token**, not a self-reported name (#188). Standing grants exist only for token-identified cloud agents. Local MCP agents over loopback — a name proves nothing there — get per-call approval, or nothing.
- **Consent is bound to what was shown** (digest of agent, connector, scope, TTL), as with agent changes in `a265a533`.
- **Outside actions have no standing yes** (#188). Read grants expire (proposed default 24 hours; owner decision).
- **Revocation is immediate and double-checked**, including on requests already in flight, as with the inbox token today.
- **Receipts and no silent replay** (#501): every outbound effect is recorded before it leaves, with stage (not sent / sent / uncertain) and target; uncertain is never retried automatically.
- **Private and local-only restrictions apply before retrieval**, not after.
- **One workspace.** A grant belongs to one workspace; changing the workspace or restoring a backup ends it.
- **Audit without content.** Grant, revoke, use and deny go to the #188 audit log; never the text that was fetched or sent.
- **Not a proxy.** The broker exposes only declared operations per connector; no arbitrary HTTP, no generic URL fetch; it reuses the address checks of `mcpReach.ts` / calendar `provider.ts` (no private ranges, no redirect to another host with a secret).

## Recommended next 3 PR slices

In priority order. Effort is (I) for one maker, tests included.

| # | Slice | What it contains | Why this order | Effort |
| --- | --- | --- | --- | --- |
| 1 | **Google OAuth connection foundation + Gmail read-only** | In `@solum/core`: a small connector registry (states, capability record, scope list per service) and a Google account: OAuth 2.0 authorization code + PKCE with a loopback redirect (`127.0.0.1`), refresh in `solumd`, tokens in `Credentials` (keychain), incremental scope requests per service, revoke on disconnect; onboarding text for a Personal-mode Google Cloud client (user brings their own client ID); **Gmail read-only** (`gmail.readonly`): search, read a thread, bounded excerpts, provenance `mail`; no send, no drafts yet. Connections gets a Google card with a row per service and its state. Fake Google OAuth/token/Gmail server in tests. EN/KO/JA strings. Real-account check on the owner's machine, recorded | Everything else (Drive, Docs, Contacts, the broker, and Calendar/Tasks hand-offs) reuses this. Gmail is the service people notice first and has the most sensitive scopes, so the consent wording is tested early | 2–3 days |
| 2 | **Shared-connection broker v1, wired to Gmail** | Broker store (agent token id, connector, capabilities, expiry, workspace); `connections_list` / `connections_request` / `connections_call` on the **agent inbox** port (HTTP + MCP); consent cards in Connections and Security following #188's digest-bound asks (Allow once / Allow 24 h read / Do not allow; Connect card for a service not connected yet); per-call approval for send or write; immediate revocation and restore clearing; permission log + outbound receipt (#501 shape); "what leaves your computer" entries; docs page. First connector wired: Gmail read (and a send path only behind per-call approval once slice 1 adds it) | Proves the owner's key idea on one real connector before breadth multiplies; small because the inbox token, permission store and approval pattern already exist | 2–3 days |
| 3 | **Google Workspace family breadth** | Drive (Picker + `drive.file`, with `drive.readonly` as an explicit advanced choice), Docs, Sheets and Slides read, Contacts (People `contacts.readonly` + directory) — each a row with its own toggle and read/write split; incremental cursors and backoff; bounded excerpts; fake server tests; EN/KO/JA. Notes that Calendar two-way is #143 and Tasks two-way is #144, using the same Google account | Completes the owner's "connect all of Google" in the least-privilege order; `drive.file` keeps the default out of Google's restricted-scope review | 3–4 days |

After these: the Google write/send capabilities (draft-first Gmail send, Docs/Sheets edit), Slack/Notion connector rows, the Microsoft 365 family, and the **Apple hardware verification run** for #143/#144/#489–#491 — that run is not a PR; it is a recorded test on the owner's Mac that gates the first "Connected" badge for Apple.

## Decisions for the owner

| # | Decision | Suggestion |
| --- | --- | --- |
| 1 | Google OAuth client: each user's own Google Cloud client (Personal mode, no verification, a few clicks) or one Solum client (needs Google verification for restricted scopes and maybe a security assessment) | Personal-mode client first; a Solum client later if the owner wants one-click |
| 2 | Drive scope: `drive.file` + Picker (non-sensitive, only picked files) or `drive.readonly` (whole-Drive search, restricted) | Start `drive.file`; offer `drive.readonly` only as an explicit advanced choice |
| 3 | Gmail send: draft-first (agent writes a draft, the user presses Send) or direct send behind a per-call approval | Draft-first by default; direct send only if the user turns it on |
| 4 | Default lifetime of a read grant to an agent | 24 hours, auto-expiring; write and send never standing |
| 5 | Do local agents on the loopback MCP port get standing connection grants? | No — only token-identified cloud agents; local agents ask per call |
| 6 | May cloud agents use Apple connectors through the broker once verified? | Yes, read time-bound; send per call; only while the Mac is on |
| 7 | Next family after Google: Microsoft 365 or Apple first? | Apple verification on hardware first (it is an owner follow-up), Microsoft 365 next in code |
| 8 | Per-connector follow-up issues after this doc | Create one issue each for Gmail/Google foundation, the broker, Drive/Docs/Sheets, Contacts, Slack, Notion, GitHub, Linear, Figma, Discord, Microsoft 365 — with the template of #489–#491 (permission scope, read/write boundary, keychain, fake-server tests) |
| 9 | Apple Mail and Messages route | Mail: decide on Apple Events Automation vs an IMAP/OAuth mailbox. Messages: keep BlueBubbles as the only route until Apple offers a supported one |

## Not verified

- No real provider account was used for this page. Google's Workspace MCP servers were read about, not connected. No Slack workspace, Notion, GitHub, Linear, Figma, Discord or Microsoft 365 connection was made.
- Whether a local-only app that ships its own OAuth client with Google **restricted** scopes (Gmail read, Drive read) must complete Google verification or a security assessment is not stated plainly in the pages read. Google's Personal-mode client for one's own account is described by Google as not needing verification; that is the route recommended.
- Grok Bot's 945 is what its public marketplace page shows; the connector list beyond the help pages comes from third-party trackers (GrokMag, MCPwell, Grokbot.tools), not from xAI.
- Composio's own numbers disagree across pages (2,000+ apps on the site, 2,580 toolkits in the docs).
- Discord's MCP endpoint (`https://mcp.discord.com/mcp`) is described by one third-party document; Discord's developer pages read here cover OAuth2 and bots only, so no official Discord MCP server is counted.
- Microsoft's Work IQ MCP and the workload MCP servers are preview or legacy per Microsoft's 2026-11-19 page; not tried.
- Google Tasks' 50,000 queries/day project quota, the absence of push notifications and "not on the restricted list" come from a third-party skill note (2026-09-20) and the Tasks API reference (which lists only `tasklists` and `tasks`), not from Google's quota page or the Cloud console.
- Notion token lifetime and refresh behaviour were not checked.
- Apple OS prompts, iCloud state, and whether Apple Events is acceptable for Mail and Notes were not tested on hardware; PR #358 says the same.
- X and YouTube API price/quota details were not checked in this pass.
- The per-connector effort figures are estimates (I), not measurements.

## Sources and their age

Read on 2026-12-29 and 2026-12-30 unless a line says otherwise.

**Grok Bot (xAI)**

- [Connect plugins](https://grok.com/help/grok-bot/connect-plugins) — help page, read 2026-12-30
- [Use the computer and apps](https://docs.grok.com/grok-bot/computer-and-apps) — token model, custom connectors, app list
- [MCP support](https://x.ai/docs/grok-bot/mcp.md) — transports, OAuth 2.1 + PKCE, DCR/CIMD, resources/prompts
- [Plugin Marketplace](https://grok.com/marketplace/plugins) — "945 plugins", read 2026-12-30
- [GrokMag connector list](https://grokmag.com/grok-bot/marketplace/connectors/) — third-party, October 2026, updated December 2026
- [MCPwell Grok Bot connectors](https://mcpwell.com/platforms/grok-bot/) — third-party, checked 2026-12-11

**Google**

- [Configure the Google Workspace MCP servers](https://developers.google.com/workspace/guides/configure-mcp-servers) — updated 2026-12-18
- [All Google Workspace MCP server tools](https://developers.google.com/workspace/guides/mcp-server-tools) — updated 2026-12-17 (tool counts per server)
- [Choose Gmail API scopes](https://developers.google.com/workspace/gmail/api/auth/scopes)
- [Choose Google Calendar API scopes](https://developers.google.com/workspace/calendar/api/auth) — updated 2026-09-03
- [Choose Google Drive API scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) — updated 2026-09-03
- [Docs API scopes](https://developers.google.com/workspace/docs/api/auth), [Sheets API scopes](https://developers.google.com/workspace/sheets/api/scopes), [Slides API scopes](https://developers.google.com/workspace/slides/api/scopes) — updated 2026-09-03
- [Google Tasks API auth](https://developers.google.com/workspace/tasks/auth) and [tasks.list](https://developers.google.com/workspace/tasks/reference/rest/v1/tasks/list) — updated 2026-09-03 / 2026-12-01
- [OAuth 2.0 Scopes for Google APIs](https://developers.google.com/identity/protocols/oauth2/scopes) — People API, Forms API, Meet API sections; updated 2026-09-14
- [Contacts API migration guide (People API)](https://developers.google.com/people/contacts-api-migration) — updated 2026-03-02
- [Authenticate and authorize Meet REST API requests](https://developers.google.com/workspace/meet/api/guides/authenticate-authorize) — updated 2026-09-14
- [Google Keep API](https://developers.google.com/workspace/keep) — enterprise use; page updated 2025-09-26; enterprise-only confirmed by third-party answers (Stack Overflow, Google Workspace CLI discussion, 2026-03)

**Other catalogs**

- [Claude Connectors directory](https://claude.com/docs/connectors/directory) and [Use connectors (Claude Help Center)](https://support.claude.com/en/articles/11176164-use-connectors-to-extend-claude-s-capabilities) — help article updated 2026-12-22
- [Plugins in ChatGPT (OpenAI Help Center)](https://help.openai.com/en/articles/20001256-plugins-in-chatgpt) — updated 2026-12-28; [Plugins landing page](https://openai.com/business/plugins/)
- [Composio toolkits docs](https://docs.composio.dev/toolkits.md) and [composio.dev](https://composio.dev/) — read 2026-12-30; [correcting the record on integration counts](https://composio.dev/content/correcting-the-record-soc2-credentials-integrations) — 2026-10-02
- [What is Zapier (docs)](https://docs.zapier.com/zaps/what-is-zapier) — updated 2026-12-09; [Introduction to apps](https://help.zapier.com/hc/en-us/articles/21996626006541-Introduction-to-apps-on-Zapier) — updated 2026-12-01
- [n8n integrations](https://n8n.io/integrations/) — "2,000+"; [n8n docs on nodes](https://docs.n8n.io/integrations); third-party count 2,192 (2026-09-20)
- Official MCP Registry counts through independent trackers: [MCPProbe, December 2026](https://mcpprobe.com/reports/2026-12) and [Datacensus](https://agents.datacensus.org/mcp/) — both retrieved 2026-12-29

**MCP specification**

- [Authorization (2026-07-28)](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization) — OAuth 2.1, PKCE, RFC 9728, RFC 8707, CIMD; DCR deprecated
- [Security best practices (2026-07-28)](https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/security_best_practices) — confused deputy, **token passthrough forbidden**, SSRF

**Connector auth details**

- Notion: [Connection capabilities](https://developers.notion.com/reference/capabilities), [Request limits](https://developers.notion.com/reference/request-limits), [Notion MCP](https://developers.notion.com/guides/mcp/get-started-with-mcp), [connections and tokens](https://developers.notion.com/guides/connections-and-tokens/overview)
- Slack: [Slack MCP server overview](https://docs.slack.dev/ai/slack-mcp-server.md), [Scopes](https://docs.slack.dev/reference/scopes.md), [mcp.slack.com OAuth metadata](https://mcp.slack.com/.well-known/oauth-authorization-server)
- Linear: [MCP server](https://linear.app/docs/mcp)
- GitHub: [Remote GitHub MCP server](https://github.com/github/github-mcp-server/blob/HEAD/docs/remote-server.md)
- Figma: [Figma MCP server](https://developers.figma.com/docs/figma-mcp-server/), [remote server setup](https://developers.figma.com/docs/figma-mcp-server/remote-server-installation/)
- Discord: [OAuth2 and permissions](https://docs.discord.com/developers/platform/oauth2-and-permissions), [Gateway privileged intents](https://docs.discord.com/developers/events/gateway), [Privileged Intent review](https://docs.discord.com/developers/gateway/getting-started-with-privileged-intent-review)
- Microsoft: [Understand MCP server options in Agent 365](https://learn.microsoft.com/en-us/microsoft-agent-365/tooling-servers-overview) — updated 2026-11-19; [Work IQ MCP overview](https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/work-iq/mcp/overview) — updated 2026-11-18
- WhatsApp: [Pricing on the WhatsApp Business Platform](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing) — charges effective 2026-10-01; [Service messages and the 24-hour window](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages)
- Third-party remote MCP check (2026-12-16): [Nebula, 11 remote MCP servers](https://www.nebula.gg/blog/remote-mcp-servers-with-oauth)

**Solum itself**

- Issues: [#521](https://github.com/hyungchulc/solum/issues/521) and its two owner comments, [#18](https://github.com/hyungchulc/solum/issues/18), [#143](https://github.com/hyungchulc/solum/issues/143), [#144](https://github.com/hyungchulc/solum/issues/144), [#168](https://github.com/hyungchulc/solum/issues/168), [#183](https://github.com/hyungchulc/solum/issues/183), [#188](https://github.com/hyungchulc/solum/issues/188), [#199](https://github.com/hyungchulc/solum/issues/199), [#277](https://github.com/hyungchulc/solum/issues/277), [#487](https://github.com/hyungchulc/solum/issues/487), [#489](https://github.com/hyungchulc/solum/issues/489), [#490](https://github.com/hyungchulc/solum/issues/490), [#491](https://github.com/hyungchulc/solum/issues/491), [#501](https://github.com/hyungchulc/solum/issues/501)
- PR [#358](https://github.com/hyungchulc/solum/pull/358) and its `docs/apple-connections.md` (open at the time of writing)
- Code at `a265a533`: `packages/core/src/adapters/` (channels, mcpOauth, mcpAccounts, agentInbox), `packages/core/src/calendar/`, `packages/core/src/reminders/reminders.ts`, `packages/core/src/security/` (keychain, permissions, provenanceGate)
- Docs: [channels](channels.md), [permissions](permissions.md), [calendar](calendar.md), [security](security.md), [agent inbox](integrations/agent-inbox.md)
