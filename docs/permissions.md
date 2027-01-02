# Permissions center

Issue #188. One place that shows what an MCP server, skill, connector or agent may do, since when, and when it
last did it, and takes it back. Everything in this document lives in One DB of the workspace; nothing is sent anywhere.

There are two kinds of permission, one list and one log:

- **Switches of features.** A tool of an MCP server, a connected chat, a memory folder, the default model and the
  like have a switch in their own feature. The feature decides by that switch, and only that switch. See
  [The screen](#the-screen).
- **Rules** in the store of this page (`packages/core/src/security/permissions.ts`), for whoever has no switch of its
  own. Nothing in the app asks this store yet, so nothing makes a rule either. The screen, the log, taking back and
  a restore cover rules already. Changes of agents over MCP are asked about one by one, see [below](#changes-of-agents-over-mcp).

## The screen

**Security → What you have allowed**, also from Settings → Privacy & Security, lists both kinds
(`packages/daemon/src/permissions.ts`, `GET /api/permissions`). Each entry is read from its feature or from the store at
that moment. There is no copy that could say something else, and nothing can be allowed there.

- `POST /api/permissions/revoke` takes back the entries as the app has shown them, each with its `id` and its `revision`
  (a digest of what the permission is now: its level, the tool's digest, the destination, the models and so on). A switch
  is moved by the switch of its feature, a rule with `revoke`. When an entry has changed meanwhile — the default model is
  another one now, a tool was described differently and allowed again, its level changed — it is **not** taken back: it is
  named in `failed` with `It has changed since you saw it, so it was not taken back. Look at it again.`, and the answer carries
  the new list. So what another window allowed meanwhile stays and shows up. The request needs `X-Solum-Request: 1`, because
  going back to another memory can start the program that reads it.
- One that fails keeps no other from being taken back. The answer names it with the reason, and also one that is still
  there at the end, such as when another window allowed it again at the same moment.
- **Take everything back** leaves refusals (`deny`) alone, because without one a request would be asked again. Each
  refusal can be removed by itself.
- The search of the web in Home is an entry as long as the setting **Allow automatic web search in Home** is on and Home is not
  kept to this computer. It is on from the start, so a log that is older than this entry finds it so: nothing is written down as
  allowed on that day, and the entry says that it is not known since when. Its last use is the last search in the list of what was sent.
- The section **What has no standing permission** says what asks or is switched on each time: a search of the web in a meeting, tools,
  speech recognition (by what the setting for one that may send the sound away is) and the jobs of the scheduler.
- What this means for something that is running is in [security](security.md#what-is-allowed-and-taking-it-back).
- An address is shown without what follows a `?`, and in a command the value of an option or a variable that is
  called like a key is `[redacted]`. A secret in another place, such as the path of an address, is not recognized.

## Where this Mac is

Location is no entry of this list, because there is no standing yes for it. The switch in **Connections → Location** only lets a model in Home
ask. Each question shows what would go and to whom, and needs a yes of its own. Each yes is in the audit log as `Solum: current location`,
without the place. macOS keeps a permission of its own for the app, in System Settings. See [apple-connections.md](apple-connections.md#location).

## What a permission is

A grant belongs to one **subject** and one **capability**:

- Subject kinds: `mcp_server`, `skill`, `connector`, `agent`, each with its own id (the server id, the skill id, and so on).
- Capabilities: `read_files`, `write_files`, `network`, `run_commands`, `send_messages`, `outside_action`.

A grant has a **scope** and a **mode**:

| Mode | Meaning | Scope |
|---|---|---|
| `once` | Allow once. The next matching request uses it up. | The exact requested target |
| `always` | A standing rule until revoked. | A folder prefix (`read_files`, `write_files`), a host or `*.host` (`network`), an exact command (`run_commands`), or the exact outside action and target (`send_messages`, `outside_action`). `*` covers everything except outside actions. |
| `deny` | A standing refusal. It always wins over an allow. | Same as `always`; `*` refuses the whole capability, including outside actions. |

Targets are canonical and ambiguous input is refused, never widened:

- **Folders** (`read_files`, `write_files`): an absolute path only — a POSIX path starting with `/` or a Windows drive
  path such as `C:/work`. Forward slashes, no trailing slash (a drive root is kept as `C:/` and normalising it again
  is a no-op), no empty segment, no `.` or `..` segment, no wildcard. Leading/trailing whitespace is refused rather
  than trimmed, and a POSIX path containing a backslash is refused as ambiguous (a backslash is only a separator in a
  Windows drive path). A Windows path also refuses a colon segment (alternate data stream, `file.txt:stream`), a
  segment ending in a dot or space, and reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`,
  `LPT1`–`LPT9`, with or without an extension). A path with a Windows drive letter is compared without case. A
  relative path or a UNC path is rejected. A folder grant covers the folder and everything under it, and never a
  sibling with the same text prefix (`/Users/amy/Documents` does not cover `/Users/amy/DocumentsBackup`). The
  executor that acts on an allow must resolve symlinks/reparse points and re-check the folder identity at the moment
  it acts (this store validates the path spelling only).
- **Hosts** (`network`): a lower-case host name, optionally with a port (`1`–`65535`, checked and dropped), without
  scheme, path, user name or wildcard; bracketed IPv6 literals are accepted. A scope may be a plain host or `*.host`,
  which covers subdomains only, not `host` itself.
- **Commands** (`run_commands`): one exact line; `*` as a scope covers any command.
- **Outside actions** (`send_messages`, `outside_action`): `<action>:<target>` with a lower-case action name and a
  non-empty target (for example `email:amy@example.com`). The target must be exact — no `*` or `?`. The action and
  target must match a standing rule exactly; a wildcard standing allow is rejected for them.

All text refuses control characters and is bounded (subject id 200, target 1000, actor 200 characters).

## How a request is decided

The caller calls `PermissionStore.evaluate(request)` before it acts:

1. A matching `deny` grant → **deny**. The reason starts with `Denied:` so the model can be told, and a `denied` entry
   is written to the permission audit log.
2. A matching allow grant → **allow**, trying `once` before `always` whichever was created first. A `once` grant is
   spent only by a request for exactly the target it was granted for (never a child folder or another host), by a
   delete that must affect exactly one row; if it cannot be spent the request is `ask`, never an allowance.
   An `always` grant covers its scope and gets its `lastUsedAt` and `useCount` updated. Either way a `used` entry is
   written.
3. Otherwise → **ask**. The caller shows the person the exact capability and target and records the answer with
   `PermissionStore.decide(request, choice, { scope })`:
   - `allow_once` → a `once` grant for the exact target;
   - `always_allow` → a standing allow for `scope` (which must cover the requested target);
   - `deny` → a standing refusal.

Every decision that changes a grant and its audit entry runs in one transaction: if the audit write fails, the grant
write is rolled back with it. `revoke` and `resetAll` check the actor before anything changes.

Outside actions (`send_messages`, `outside_action` — send, post, delete, pay) always fall through to **ask** unless the
person already made a standing rule for that exact action and target. A wildcard standing allow is rejected for them.

`list()` returns every grant (newest first, optionally by subject and capability) with when it was granted, when it
was last used and how many times, for the screen. `revoke(id)` removes one grant and `resetAll()` clears every
subject's grants, refusals included. The screen does not use `resetAll()`, for the reason above.

## The log

`permission_audit` is the one log, for rules and for switches. `history()` reads it in pages for the app
(`GET /api/permissions/log`), and `listAudit(limit)` returns the newest entries. Agents have no tool for it.

| Event | Written when |
|---|---|
| `granted`, `revoked` | A rule was made or removed, or a switch is another than the last time that Solum looked. |
| `used`, `denied` | A rule or a switch let something through or refused it, or the user refused a call. |
| `reset` | `resetAll()` was called. |
| `began`, `found` | Solum looked at the switches for the first time, and what was on already. Nobody knows since when. |

An entry about a switch has no capability. Its `subject_kind` and `subject_id` are the id on the screen (`mcp:<server>:<tool>`,
`agents-write`, ...), `target` is the name of the server, tool or messenger, and `mode` is what the switch was from then on:
`off`, `ask`, `on` or `free`. It never has what was asked, sent or answered. Such an entry is only a record: `evaluate()` and
`list()` do not read it, and no feature does.

What looks like a key in a command is not written into the log. The rule itself keeps the whole command, because it has to
match exactly. `granted`, `revoked`, `began` and `found` stay for good, because they say since when something is as it is. Of `used`
and `denied`, the last 1,000 of each subject kind stay, and beyond that the last one of each subject and actor.

## A tool that is always allowed

What **Always allow this tool…** means for a tool of an MCP server that changes something or reaches outside (#844). It is kept with the
tool in `mcp_servers.tools`: `mode: "free"`, `warned`, and `reach`.

- **The yes counts in every later message**, with any input, also after another tool has answered and after a restart. It ends when the
  user takes it back or chooses "Ask before each call", when the server describes the tool in another way, and with a restore.
- **How far it goes is chosen with it.** `reach` is `"any"`, or the list of those who get the call. The question carries `to` when its
  input says who that is, and then offers **Always to {to}** first and **Always, to anybody** beside it. Without `to` there is only
  **Allow it always**, and the warning says that Solum cannot tell who gets it. A second yes adds to the first one.
- **Who gets a call** (`recipientsOf` in `packages/core/src/models/toolFit.ts`) is what stands in a field for that (`to`, `cc`, `bcc`, `recipients`,
  `attendees`, `channel`, `chat_id` and the like), and every mail address or number that stands alone in any other field. A call that has
  anybody else, or nobody, is not covered by a yes for Mia. That is compared and never asked of a model. A field that Solum does not know,
  with a name instead of an address, is not recognized. The look below still sees it.
- **What the user says now is worth more than a yes from before.** Right before each such call, the model of the chat gets one short
  request (`fitsMessage`): the message, up to three earlier ones of the user, the tool, the input, and which parts of the input only a tool has
  said. It does not get what the tools have answered, so a page cannot talk to it. It says whether the message asks for this call. There is
  no list of words.
- **Everything but a clear yes is a question**, with `doubt` saying why: `other`, it does not fit; `unknown`, nobody could find out (a limit,
  no answer in 60 seconds, an answer that cannot be read, a model that may not be asked); `again`, exactly this call was made already
  in this answer. After a no of the user, the same tool is asked about for the rest of the answer. Neither of these two needs a
  request. A question with a `doubt` offers **Allow once** and **Do not allow**, because the yes for good is there already.
- **What it costs.** One request with low effort for each call that would otherwise have been a question. It is counted in Usage like any
  other, and is in the list of what was sent as "Whether a call fits the message". There is none for a tool that only reads, in a meeting, for
  a call that is not covered, and for one that is asked about each time. When no tool has answered yet, the message and the model are the only source
  of a call, but the look is made all the same: only its words can say "do not send anything".
- **It is no proof.** A model can be wrong in both directions. An address that a tool has said for somebody whom the user has named can pass
  when it looks right. Whoever wants more allows single recipients, or asks before each call.
- **A yes from before this** has no `reach`, only `targets`. It stays what it was: the exact input under the exact message, before any
  tool has answered. The next question offers the new one.
- **For another window or device that shows the question:** `POST …/calls/:id` with `{ approved: true, always: true, warned: true, covers }`, where `covers`
  is `"recipients"` or `"any"`. Without `covers`, as from a version that does not know it, the yes stays the narrow one of before.

## Changes of agents over MCP

`db_create_record`, `db_change_event`, `db_change_task`, `scheduler_run` and `settings_update` (only how Solum looks) wait for a yes of the user
(`packages/daemon/src/agentChanges.ts`, `packages/core/src/security/agentAsks.ts`). Until now they went through without a
question in the standard setting, so an agent that writes today waits too. Connections says so. A memory proposal has its own
approval and is not asked about here. What was refused before, such as any other setting, or everything with the strict gate, is
refused as before, and nobody is asked.

- **The agent** gets `isError: true` with `status: "waiting"`: nothing was changed, the user has been asked, and until when it
  waits. The same call again asks nothing new and hears what became of it: `waiting`, `doing`, `refused`, `unclear`, `done` or `expired`.
- **The user** sees it in Connections, in Security and as a notice: the way that the agent came, what it calls itself, and the
  whole record, the job with its name and description, or each setting with its old and new value. The answers are Allow once and Do
  not allow. The steps of a job are not listed there.
- **An event** (`db_change_event`, #143) is shown with each field as it is and as it would be, and for how much of a row, when it repeats. The change is then made as one of the user in the app: with a receipt in the
  history, with Undo in the same list, and into its calendar where the user lets Solum write there. An event with guests cannot be asked for, because its server may send them a message.
- **A task** (`db_change_task`, #144) can get another due date or none, be finished, or be opened again. It is shown as it is and as it would be. For a new date of one that repeats, the agent has to say whether that is
  for this one or for all that follow, and the card says so, and also when the next one comes. The change is made as in the app, with the same receipt and Undo, and a list that Solum writes to gets it with its next pass.
  Agents that come through the inbox can only take and answer tasks that the user left there. They cannot ask for changes, and this has not changed.
- **There is no yes for good.** Solum cannot tell one agent from another. A name is only what the agent calls itself: `clientInfo.name`
  of its connection (over HTTP, of the request, which only 2026-07-28 has), or else the argument `agent`. Any program can say any
  name, so it is shown and written down, and allows nothing. No rule can have the capability `change_solum`, and one that a
  database has from a test is neither asked nor listed.
- **Solum makes the change itself at the yes**, instead of letting the agent try again. So there is no yes that lies around and
  could be used for something else, or twice, and it also works when the agent has gone. For a day (a job: an hour), the same call
  gets the result of then and makes nothing. After that it asks again. Another content is another question at any time.
- **A yes is bound to what was shown.** It carries a digest of the question with its content and what that is about at that
  moment, such as the description and the version of the steps of the job, or the setting as it is. The digest and the switches are
  checked in the transaction that makes the record, changes the setting or begins the run of the job (`runJobNow` with `check`), also
  against other programs on the workspace. The run then has exactly those steps, whatever is saved meanwhile. When something is
  another by then, nothing is done, the yes is not used up, and the user looks again. The same holds when the job runs already, when
  something cannot be written, and when Solum is closing.
- **After a stop in the middle**, a record or a setting is there with the word that it is done, or neither is, and then the question is
  gone. A job is different: it can have done a part or all of it. So the same call hears `unclear` for a day and starts nothing.
  The user sees it in the same places, with "I have looked". After that, or after the day, the same call is a new question.
- **A record that was made can be taken back.** The question is its receipt, in the history of the record. Connections and Security show
  what agents have added in the last day with Undo, and the history of the record has it after that too. See
  [security](security.md#changes-by-the-assistant-and-by-agents). A setting and a run of a job have no Undo.
- **When nobody answers in time**, the question has ended for good: no yes counts for it, also not from a card that is still open, and
  setting the clock back brings nothing back. For a day it is listed under **Not answered in time**, with who asked, when, and what it was about
  (the kind and the title of a record, the job, or the names of the settings). A title is without what looks like a key, and cut after 80
  characters. The rest of the content is gone from then on. The day begins when Solum notices that the time is over, so what ended while it
  was closed is still seen. The agent hears `expired` once, with the advice to ask again if it still matters or to tell the user in its own
  chat. The same call after that is a new question, and the old one leaves the list. **Let it ask again** takes it off the list at once and
  lets the next call be a new question without `expired` first. It allows nothing. Of one name the 5 newest are shown, 20 in all, and the
  others are counted. The notice is one for all of them, and is new again only when another one ends.
- **How long a question waits** is a setting under Privacy & Security (`privacy.agentAskWait`): an hour, until nine in the evening by the
  clock that the jobs go by, or a day. With the evening it is never less than an hour, and an hour from nine to midnight. It counts for
  questions that come after the change. Agents cannot change it, and after a restore the shorter time of both counts.
- **Limits:** 5 can wait for one name and 20 in all, 30 can come in an hour, and one has at most
  20,000 characters. An agent over the limit hears that nothing waits.
- **What ends all that waits:** moving one of the switches for agents (off, HTTP off, strict gate) in either direction, and a
  restore, which also ends what is unclear and what is listed as not answered. A start of solumd ends nothing: what waits is there again with
  the same content and the same time, and the yes is compared as always. Without a running solumd, `solum-mcp`
  says that nobody can be asked, keeps nothing new, and does not use up the one `expired`.
- **What is kept:** the content only until it is made or refused. After that the id of what was made, and of an unclear job its id. Of one that nobody
  answered, see above. The table `agent_asks` is in no export and not synced, and a restore empties it. A backup that is made while something waits has it.
- **In the log:** the yes or no of the user with the way in, the name and the kind of change, and each use. Never the content. A
  question that waits or runs out is not in it. A yes counts once. That to a connection says until when the right lasts, in `scope`, and not `once`.

An agent of the inbox that asks to use a connection waits in the same place, see [connectors.md](connectors.md). The switches for MCP and the strict gate do not end
that, because the inbox has switches of its own.

## Per-agent Memory Forest read permission (#524)

A cloud agent (Pickle, Muse, a named MCP client or a local CLI agent) reads Memory Forest pages only after the user said
yes to that agent. The store and the enforcement helper are `packages/core/src/memory/forestGrants.ts`
(`ForestReadGrants`); the daemon serves them at `/api/forest-grants` (below), and every MCP read path checks them
(below). The user answers in **Memory Forest access** in Security (`apps/desktop/src/components/ForestGrantsCard.tsx`).

- **Default is closed.** A missing, switched-off (`disable`), revoked (`revoke`) or expired (`expiresAt`) grant allows
  nothing. `authorize` reads the database on every call — there is no cache — so a revoke refuses the very next read,
  and `guardedRead` checks again after a read that was already waiting and discards its result when the grant ended
  meanwhile.
- **Scope** is `all`, a list of `folders` (relative to the Memory Forest), of `tags` or of `layers` (`xltm`, `ltm`, `mtm`, `stm`,
  `daily`, `wiki`). The layer of a page comes from its path in the memory that is in use (`layerOfPath`); a page without a
  known layer is in none. A folder covers itself and
  everything under it, never a sibling with the same text prefix. Paths and tags are compared in NFC and without case,
  so Korean names written in NFD match the same name in NFC, and on macOS/Windows a different case cannot leave the
  scope. Every path is checked before a grant is considered: no traversal (`.` / `..`, also percent-encoded), no
  absolute path, backslash, wildcard, colon, trailing dot/space or `.solum-meta`, and only `.md` pages. An invalid path
  or an empty/unknown tag list is refused, never widened.
- **Mode** is `read-only` (default) or `propose`. `propose` also lets the agent propose a page change through MCP
  `memory_propose_write` (below); it is never a commit, and a read grant never turns into a write one.
- **One-time prompt.** The agent asks first: `requestPrompt` records `asked` for that agent and returns `show: true`
  once; a second call does not prompt again. `declinePrompt` records `declined`, keeps memory closed (revoking a grant
  if one was there) and the agent is not prompted again. `reopenPrompt` lets the user reconsider, and an explicit
  `grant` replaces the earlier scope and clears the prompt. An agent whose grant expired may be asked again; one that
  the user switched off or revoked is not. A revoke also ends an ask that waits, so an inbox agent that is removed
  leaves none. An id that the app does not show (it looks like a key or a home folder, `showableAgentId`) is not asked
  about, and no more than 20 agents wait at once, because a name costs nothing.
- **The user hears of it.** Each ask that waits is one notice (`forest_ask` in `packages/core/src/notices.ts`) until it is
  answered, also one that was recorded before there was a screen. It names the agent, says whether that is only what the
  agent calls itself or an inbox agent known by its token, and leads to the ask in Security. Nothing is allowed by
  opening it: the scope has no preselected choice, and the exact yes is shown before it is sent. A new ask after an
  expired yes is a new notice.
- **Stays on this device.** `forest_read_grants` and `forest_read_prompts` are in neither the export nor sync
  (`LEFT_TABLES`, `NOT_SYNCED`). A restore clears both (`clearRestoredForestGrants`), so the agent asks again. No page
  content is written to these tables or to a refusal reason.
- **Daemon API** (`packages/daemon/src/forestGrants.ts`, routes in `app.ts`). `GET /api/forest-grants` lists every grant
  and prompt. `PUT /api/forest-grants/:agentId` is the user's explicit yes for one agent with `{ scope, mode?,
  expiresAt?, agentName? }` (a new yes replaces the earlier scope and clears the prompt; the name the agent gave when it
  asked is kept when the yes does not name it). `POST /api/forest-grants/:agentId/disable` and `.../enable` switch a
  grant off and back on; `.../revoke` revokes it for good; `POST /api/forest-grants/revoke-all` revokes every grant and
  says how many. `POST /api/forest-grants/:agentId/decline` answers no to a request (`reopen` clears a declined answer
  so the agent can ask once more). A revoked or expired grant cannot be switched back on (409) and needs a new explicit
  yes. Each of these changes needs the header `X-Solum-Request: 1`, and in the packaged app also the credential of the
  start and the exact workspace ([security](security.md#which-agent-may-read-the-memory)). The list marks inbox agents
  with `viaInbox` and agents on this computer with `onThisComputer`, and reading it creates no table. Every change is a `settings_change` of the user in the audit log, naming the agent and scope, never page
  content. `enable` takes `seen`, the `updatedAt` of the row that the user has looked at, and refuses (409) when it was changed
  since. The card sends it, so that a switch never opens another scope than the one shown. `GET /api/forest-grants/choices`
  lists the folders, tags and layers of the memory now, up to 200 each, for the form alone. A connected Agent Memory Forest
  gives out no list, so only its layers are offered there. The API changes the same rows that `ForestReadGrants` decides on, so a revoke refuses the next read at once.
- **MCP read path** (`packages/daemon/src/forestAccess.ts`, wired in `mcp.ts` and `mcpListen.ts`). Every request to
  `memory_read`, `memory_search`, `memory_timeline`, `resources/list`, `resources/read` and `subscriptions/listen`
  asks `openForestGate` (then `accessState`) for the agent the request names itself as: `clientInfo.name` in `_meta`
  (2026-07-28, per request), the `clientInfo` of its stdio connection, or — for the three memory tools — the `agent`
  argument when a legacy HTTP client sends no `clientInfo`. An agent on this computer that the user has let in
  ([security](security.md#agents-on-this-computer)) is known by its key instead: its id is the one of the grant, and
  nothing that it says about itself counts. A request with no name is refused (and nobody is asked for
  "unnamed"). The settings switches for agents (`mcpServerEnabled`, `mcpHttpEnabled`) are checked first as before.
  - **Closed by default.** With no grant, or after its grant expired, the call is refused with `-32001` and
    `requestPrompt` asks the user once (the prompt is listed by `GET /api/forest-grants`). A switched-off or revoked
    grant is refused without asking again. Every decision is read from the database again, and a list, search,
    timeline or read that was already waiting re-checks the grant afterwards: a revoke, switch-off or expiry during
    the wait discards the result.
  - **Scope on each path.** `folders` is decided by path before a page is opened: a page outside the scope is never
    read, `memory_search` passes an `only` filter for it, `resources/list` paginates over the visible pages only, and
    `resources/read` / `memory_read` are refused with the store's reason. A `tags` scope reads the page to see its
    YAML front matter `tags:` (a page without one has no tags) and then decides; hits, timeline entries, resources and
    list changes are filtered the same way. The filter always comes before a limit: a search goes on until the limit is
    reached or no hits are left, and `memory_timeline` with a `limit` gives the newest entries of what the agent may see,
    with a `note` when there are older ones (`keep: "oldest"` gives the oldest). A connected Agent Memory Forest ranks
    over all of its pages, so `memory_search` with a `folders` scope is refused there with words that say so and what to
    do instead, never with an empty list. No answer says how many pages were left out or what they are called.
    `subscriptions/listen` requires the same active grant: only subscribed
    URIs inside the scope are acknowledged, a `folders` scope hears `resources/list_changed` only when a page of its
    folders changes (a `tags` scope hears no list change, because that would need every page read on each look), and
    a closed grant or a new or changed grant ends the stream with `notifications/cancelled` ("revoked", "switched off",
    "expired" or "changed").
  - **Audit.** Each allowed read and each refusal writes one entry to the permission log (`permission_audit`,
    capability `read_files`, subject `agent:<name>`, target = the tool, scope = the grant's scope, decision
    `allow`/`deny`) and one `agent_service_call` entry to the security audit (`provenance: agent_service`, actor
    `mcp_http`/`mcp_stdio`, reason/summary with the agent, the tool, the decision and the scope only). No page path,
    no page content and no secret is written, and no rule is made: `list()` and `evaluate()` never read the log.
    A log that cannot be written is no error for the agent (the same as the feature log).
  - **MCP propose path** (`memory_propose_write` in `mcp.ts`, `checkForestPropose` in `forestAccess.ts`). Every
    proposal goes through the same `forestGate` (agent name from `clientInfo.name`, the stdio connection or the
    `agent` argument; unnamed refused; one-time prompt; no grant, revoked or switched off refused) and then
    `checkForestPropose`: the cleaned path must be a `.md` page inside the grant's scope, and the grant must be in
    `propose` mode — a `read-only` grant is refused with `-32001` (outcome `read-only grant`) while the same agent can
    still read. A `folders` or `all` scope is decided by path alone. A `tags` scope is decided by the front matter
    tags of the page as it would be after the change: the existing page with an append applied, or the content given
    for a replace or a new page (so an append to a page that carries the granted tag stays in scope, and a new page
    needs the tag in what is proposed). The check reads the database again for every request, so a revoke, switch-off
    or expiry refuses the very next proposal. The proposal still follows the switch for agents (`mcpServerEnabled`,
    `mcpHttpEnabled`), is created with `provenance: agent_service` and waits for the user's approval in Solum; an
    agent's own `memory_commit_write` stays denied. Allowed and refused proposals are written to the permission log
    and the security audit like reads (capability `read_files`, target `memory_propose_write`, the agent, the
    decision and the scope only — never the proposed content, the page path or a secret).
- **Agent inbox (remote path)** (`packages/daemon/src/forestInbox.ts`, wired in `inboxServer.ts`). A cloud agent that
  comes in with an agent inbox token reads Memory Forest through the inbox MCP tools `memory_search`, `memory_read`
  and `memory_timeline` — and the same three as `POST /v1/memory/search`, `/v1/memory/read` and `/v1/memory/timeline`
  on the inbox port — and can propose a change through `memory_propose_write` / `POST /v1/memory/propose`. Its
  identity is the inbox agent the token belongs to (`AgentInbox.whose`), so the grant is looked up by that inbox
  agent's id — never by a name the request declares: an `agent` or `agentId` argument, a `clientInfo` in `_meta` or
  an `initialize` changes nothing, and a grant made for a name over MCP opens nothing here. The same `openForestGate`
  and scope rules apply: closed by default, with one prompt recorded for the inbox agent id (its inbox name shown by
  `GET /api/forest-grants`); `folders` is decided by path before a page is opened, `tags` by the front matter, `all`
  covers every page. Every call reads the token's agent, the grant and the agents switch again from the database, and
  a read that was already waiting is checked again and discarded when the grant, the token or the switch ended
  meanwhile. Revoking the inbox token or removing the agent also revokes its Memory Forest grant (`AgentInbox.revoke`
  / `remove`), so a later token does not bring it back and the user has to say yes again. Each decision writes the
  same two audit entries with actor `inbox` (the inbox agent id, the tool, the decision, the grant's scope and, for a
  proposal, the proposal id and the outcome only — never a path, its content or the token).
  - **Proposals over the inbox (Slice 8).** `memory_propose_write` goes through the same inbox gate and then
    `checkForestPropose`: the grant must be in `propose` mode and cover the page as the change would leave it (path
    for `folders`/`all`, the front matter tags after an append or the given content for `tags`). A `read-only` grant
    is refused at once (403 over HTTP, `-32001` over MCP, outcome `read-only grant`); a page outside the scope, an
    invalid path or a refusal because the grant is missing, switched off, revoked or expired is refused the same way.
    The proposal is created in Memory Forest as a pending proposal only (`provenance: agent_service`, `agent` = the
    inbox agent's name, never a name declared in the request) and recorded in `forest_proposals` by the inbox agent's
    id, so it waits in the same review queue as an MCP proposal until the user approves or rejects it in Solum;
    approval reads the grant again, so a proposal of a revoked or read-only agent cannot be approved. No tool of the
    inbox approves, commits or rolls back a proposal (`memory_commit_write`, `memory_rollback` are not there and the
    app routes do not exist on the inbox port). The allowed audit entry names the proposal id, the outcome and the
    scope only.
- **Proposal queue** (`packages/core/src/memory/forestProposals.ts` (`ForestProposals`), `packages/daemon/src/forestProposals.ts`, routes in `app.ts`). Every pending proposal that MCP `memory_propose_write` or the inbox's `memory_propose_write` (#524, Slice 8) makes in Memory Forest is also recorded as a row of `forest_proposals` in One DB, keyed by the Memory Forest proposal id, with the agent the grant was checked for, the path, layer, mode, text, model, session and evidence (same cleaning as the grant store; an invalid path, agent or value is refused and nothing is stored). `GET /api/forest-proposals` lists the queue newest first — `status` narrows it to `pending`, `approved` or `rejected` (no status = every state), `limit` is 1–200 (50 by default), `before` is the `nextBefore` of the previous page; a waiting proposal whose page changed since it was made carries `stale: true`. `POST /api/forest-proposals/:id/approve` is the user's yes: the body must carry `reviewedDigest` — the SHA-256 hex (64 lowercase characters) of the exact change the owner reviewed, the canonical text of `forestProposalReviewInput` over id, path, layer, mode, base revision and text (`packages/core/src/memory/forestReview.ts`, `forestProposalReviewDigest`); a missing or malformed digest is 400 and nothing is approved. The row moves `pending -> approved` atomically (a second decision is 409, an unknown id 404), the Memory Forest is read at the commit boundary: a queued row that differs from its pending adapter proposal (path, layer, mode, base revision, text) is 409 `queue mismatch`, a digest that does not match the adapter's pending proposal is 409 `review mismatch`, a stale proposal (page changed since it was made) is 409, the row is claimed atomically (`pending -> approved`, `store.claim`), the agent's grant is read again as the last authorization boundary before the commit (403 otherwise, and the claim is put back so the proposal stays waiting), the Memory Forest commits the change as the user's own (`memory_commit_upper` gate with `user_direct`, audited by proposal id, agent and outcome word only — never the path or the text) and the adapter verifies the digest again inside its own commit lock (`MarkdownAdapter.commitWrite(..., review)`), against the pending proposal snapshot it is about to write and before its gate or page write — a same-id change that lands after the handler's read is refused there too (409, claim put back, no success audit; an adapter that cannot check a review must refuse a commit that carries one). The `memory_commit_upper` audit entry is written only when the commit went through. So a proposal that changed after the review — even under the same proposal id — can never be committed through the queue; no screen of the app uses this route: the Memory page shows the exact text of each proposal that waits in the memory in use, and approves it with `/api/memory/commit`. `POST /api/forest-proposals/:id/reject` moves `pending -> rejected` atomically and the Memory Forest forgets the proposal as the user's own rejection; no page is written. The proposed text is kept only while the proposal waits and is dropped from the queue when it is decided. A decision made through the generic `/api/memory/commit` or `/api/memory/reject` is applied to the row (`decidedBy: "memory_forest"`) before the queue is listed, so a decided proposal never shows as waiting. An agent has no tool for the queue and `memory_commit_write` stays denied. `forest_proposals` is in neither the export nor sync (`LEFT_TABLES`, `NOT_SYNCED`) and a restore clears the queue (`clearRestoredForestProposals`). `GET /api/forest-proposals/summary` is a light summary for a badge or a dashboard — how many proposals are `pending`, `approved` and `rejected`, the latest decision time (`lastDecidedAt`, absent when nothing was decided) and how many waiting proposals are `stale` (their page changed since the proposal was made; absent when the Memory Forest cannot be read now); a decision made through the generic memory routes is applied first, and no path, text or secret is in it. `POST /api/forest-proposals/prune` removes decided rows only: rows already `approved` or `rejected` that were decided more than `olderThanDays` ago (default 90, clamped to 1–36,500) or beyond the newest `maxRows` decided rows (default 10,000, clamped to 100–1,000,000) — a waiting (`pending`) row is never deleted, whatever its age or the bounds (the same safe clamps as the routing audit log, #517). The request needs the header `X-Solum-Request: 1`, goes through the `delete_record` gate as the user's own (`user_direct`), is audited with the bounds only (never a path or a text) and returns only `{ deleted }`.

## After a restore

A yes counts only where it was given. `restorePermissions` removes every `once` and `always` rule of the backup and writes that
down. Refusals of the backup stay, and those of this workspace are added. `clearRestoredForestGrants` clears the per-agent
Memory Forest grants and prompts, and `clearRestoredForestProposals` the proposal queue, so the agent asks again. The log is that of the backup. For the switches, see
[backups](backups.md).

## What this does not do

- It does not replace the provenance gate (`packages/core/src/security/provenanceGate.ts`). Content from tools, web
  pages and messages is still untrusted data and cannot authorize an action; both checks apply.
- The store intercepts nothing by itself: a skill, connector or agent has to call `evaluate()` and then act on the
  answer. No such call exists yet. Tools of MCP servers in the chat ask with a question of their own, which shows the
  exact input and offers Allow once, Always allow this tool and Do not allow. That yes covers the tool, as its server
  describes it now (its digest). For a tool that only reads and says that it does not reach outside, it covers any input.
  For a tool that changes something or reaches outside, see [below](#a-tool-that-is-always-allowed). The call goes through
  the execution gate as `approved_plan` bound to that call, never as `user_direct`.
- Reading asks nothing for what is not Memory Forest: an agent over MCP reads records, the timeline, meetings and
  settings as long as the switch for agents is on. The timeline can be switched off on its own
  (`connections.agentTimelineEnabled`, on by default): then no tool of the Timeline, the search or a record read by id
  gives a moment of the screen. Memory Forest pages and memory resources need the per-agent grant
  above (#524), and a proposed Memory Forest change needs that grant in `propose` mode.
- It does not show the permissions a skill or marketplace item asks for before install; that comes with the
  marketplace work.

## CLI permission presets (#525)

The unified **Manual / Auto (approve for me) / Bypass permissions** choice per CLI is resolved by
`packages/core/src/models/cliPermissions.ts` (the per-CLI flag mapping and the fail-closed rules, Slice 1),
`cliCapabilityProbe.ts` (parses each CLI's own `--version` / `--help` output into verified capabilities, Slice 2)
and stored in One DB by `cliPermissionStore.ts` (`CliPermissionStore`, Slice 3). `cliPermissionProbe.ts` (Slice 5)
runs the two probe commands with fixed constant arguments (`shell: false`, 3 s timeout per command, capped at 5 s)
and fingerprints what it measured; `POST /api/cli-permissions/probe` re-probes and invalidates. The daemon serves them at
`/api/cli-permissions` (`packages/daemon/src/cliPermissions.ts`, routes in `app.ts`, Slice 4/5). The user chooses in
**Security → What command-line programs may do** (`CliPresetChoice.tsx`), and `cliStart.ts` (`CliStart`) reads the choice at
each start for `providers.ts`. What that means for the user, and what it does not protect from, is in
[security](security.md#when-a-program-may-use-its-own-tools).

- **One start.** `askModel` gets a `CliStart` only for the request that answers a message of the user in the shared chat
  (`Question.direct`, `CallOptions.turn`). `measure` probes the very file that will be started, each
  time, and applies that to the store when it differs from the last snapshot. Without a snapshot the choice does not count. `decide` runs right before the start, with nothing waited
  for in between, and `providers.ts` puts the flags of the choice in place of those that lock the program down (`raise`). Without a
  `CliStart`, or with any doubt, the arguments are those of Manual.
- **What Solum can make true.** `cliPresetOffers` says for a measured program what can be chosen and why not. The mapping has Auto and
  Bypass for Grok and Auto for OpenCode, but Solum starts the first with a setup that refuses it every tool and gives the second no tools, so neither is offered.
- **Raising needs the app.** Auto and Bypass need the managed owner request (403 without it) and a fresh probe in the same request:
  400 when the help does not list what the choice needs, 409 when the version is not the one of the yes or the choice has
  changed meanwhile. Manual and revoking need neither.
- **Taking back ends what runs.** `setPreset`, `revokeBypass` and a probe that lowers the choice abort the runs that began with it
  (`raisedRun`).

- **Manual is the default.** A CLI with no stored choice is Manual, and an unknown or damaged preset normalizes to
  Manual. Manual needs no probe, consent or attended path.
- **Only a direct user chat carries Auto or Bypass.** Every other path (background, scheduler, messenger, external
  agent — including an unknown one) resolves to the exact Manual arguments with `unattended_path`. An unattended-path
  resolve never reads or expires a stored Bypass consent, so a background job (or any other unattended caller) cannot
  revoke the user's consent or change a preset; only a direct-chat resolve or a re-probe (`applyProbe`) compares the
  stored consent with the installed CLI. A preset the CLI
  does not document, or that the installed CLI cannot be verified to accept, stays Manual; OpenCode documents no
  Bypass mode, so it has none.
- **Bypass is never chosen through the preset route.** `PUT /api/cli-permissions/:cli/preset` accepts only `manual`
  or `auto` (`bypass` is `400`). Bypass needs the warning dialog's explicit affirmative, the current terms version,
  and the exact CLI version and Bypass-plan fingerprint (`bypassCapabilityFingerprint(cli, cliVersion, args)`) of
  that CLI; the consent is bound to that CLI version and fingerprint. A changed CLI version, a changed Bypass plan
  or changed terms invalidates the stored consent so the user is asked again — an invalidated consent never counts
  again, even if the old version returns. OpenCode, a fingerprint that is not the plan of the given CLI version,
  stale terms and anything but `affirmative: true` are refused with `400` and change nothing.
- **Revoking returns to Manual at once.** `POST /api/cli-permissions/:cli/revoke-bypass` marks the consent revoked
  and lowers the preset to Manual in one transaction; choosing Manual or Auto also revokes the Bypass consent.
- **Stays on this device.** `cli_permission_presets`, `cli_bypass_consents`, `cli_bypass_audit` and
  `cli_permission_probes` are in neither the export nor sync (`LEFT_TABLES`, `NOT_SYNCED`). A restore deletes every
  consent and the probe history and puts every CLI back to Manual (`clearRestoredCliPermissions`); the audit log is
  kept as the record of what ran.
- **Re-probing the installed CLI (Slice 5).** `POST /api/cli-permissions/probe` (header `X-Solum-Request: 1`, as for
  every route that starts programs) measures the installed CLI's `--version` and `--help` again — every CLI in
  `CLI_PERMISSION_CLIS` or only the `{ agentId }` given (an unknown or malformed `agentId` is `400`) — and answers
  `{ results: [{ agentId, status, version, capabilities, invalidated, previousMode, currentMode, reason? }] }`.
  `cli_permission_probes` keeps an append-only history of readable probes (CLI, version, capability fingerprint and
  time, never raw output); the newest row of each CLI is the snapshot the next re-probe compares against. A changed CLI
  version or capability set invalidates a stored Auto preset or Bypass consent (the consent is marked
  `version_changed` / `capability_changed` and never counts again) and lowers that CLI to Manual; so does a probe that
  no longer verifies the chosen preset. A missing CLI, a timeout, a non-zero exit or unreadable output answers `200`
  with `status: "missing"` or `"probe_failed"` and fails closed to Manual (never a 500 and never a silent upgrade).
  Only the parsed version, flags and accepted values are returned: raw stdout/stderr, the child environment and any
  token are never returned, logged or audited.
- **Bypass audit log.** Every Bypass invocation has one whitelisted row — CLI, CLI version, resolved arguments,
  cwd, path (`chat`), start/end, duration, outcome, exit code — written by `recordBypassAudit`; a prompt, message, note,
  token or environment passed beside them is dropped, and anything key-shaped in `cwd` or an argument is masked.
  `GET /api/cli-permissions/audit` lists the rows newest first with keyset pagination on the stable row id: `limit`
  is clamped to 1–500 (default 50), optional `cli` filters to one CLI, and `before` returns only rows with a smaller
  row id than the cursor — pass the `nextBefore` of the previous page; the answer is `{ entries, limit, nextBefore? }`
  and `nextBefore` appears only when an older page exists. A row recorded while paging gets a higher id and never
  shifts an older page; a malformed `before` (not whole digits), `limit` or `cli` is `400`. Every entry carries only
  the whitelisted audit fields — never a prompt, message, note, token or environment — and stays masked as recorded.
  `GET /api/cli-permissions` carries the total and the latest five as its summary.
- **Audit retention.** `POST /api/cli-permissions/audit/prune` removes old Bypass audit rows in one transaction: rows
  recorded more than `olderThanDays` ago (default 90, clamped 1–36,500) and any beyond the newest `maxRows` rows
  (default 10,000, clamped 100–1,000,000), the same safe clamps as the routing audit log (#517) and the Memory Forest
  proposal queue (#524). Only `cli_bypass_audit` rows are deleted — presets, Bypass consents and probe snapshots are
  never read or touched. The request needs the header `X-Solum-Request: 1` (403 without it), goes through the
  `delete_record` gate as the user's own (`user_direct`, actor `desktop_ui`), is audited with the bounds only (never
  a row, a path or an argument), refuses a negative or non-integer bound with `400` and returns only `{ deleted }`.
  `CliPermissionStore.pruneAudit` holds the same bounds and clamps them again.
- **Probe history (Slice 7).** Every readable probe appends one row to `cli_permission_probes` — CLI, CLI version,
  capability fingerprint and time only (plus its row id); raw stdout/stderr, the child environment and any token are
  never stored. `GET /api/cli-permissions/probes` lists the history newest first, read-only and not audited: it
  starts no CLI, writes nothing and changes no preset, consent or snapshot. `limit` is clamped to 1–500 (default 50),
  optional `cli` filters to one CLI, the answer is `{ entries: [{ id, cli, cliVersion, capabilityFingerprint,
  probedAt }], limit }`, and a malformed `limit` or unknown `cli` is `400`. The route sits behind the daemon's local
  boundary (another origin is `403`, a stale `X-Solum-Workspace` is `409`).
- **Probe history retention.** `POST /api/cli-permissions/probes/prune` removes old probe history rows in one
  transaction: rows recorded more than `olderThanDays` ago (default 90, clamped 1–36,500) and any beyond the newest
  `maxRows` rows (default 10,000, clamped 100–1,000,000), the same safe clamps as the audit log. The newest row of
  each CLI is always kept, even when it is older than the bound or outside the row count, because it is the snapshot
  the next re-probe compares against — pruning never breaks the version/capability recheck. Only
  `cli_permission_probes` rows are deleted; presets, Bypass consents and the audit log are never touched. The request
  needs the header `X-Solum-Request: 1` (403 without it), goes through the `delete_record` gate as the user's own
  (`user_direct`, actor `desktop_ui`), is audited with the bounds only, refuses a negative or non-integer bound with
  `400` and returns only `{ deleted }`. `CliPermissionStore.pruneProbes` holds the same bounds and clamps them
  again. A pre-Slice-7 database (one row per CLI, `cli` as key) is migrated in place on the first store open inside a
  `BEGIN IMMEDIATE` transaction (schema creation and migration are one atomic step) without losing that snapshot; an
  orphan `cli_permission_probes_snapshot` left by an interrupted older migration is merged back rather than ignored
  (orphan rows not already in the main table first, then all main rows in insertion order — orphan copies equal to a
  main row are dropped, while a main history that repeats a tuple keeps every repeat — so the main history's insertion
  order, not the wall clock, decides the latest snapshot), and a failure inside the migration rolls back to the legacy
  table. `GET /api/cli-permissions/probes` reads the tables directly (`listProbeHistory`) without opening the store,
  so the first read of a legacy workspace creates or migrates no schema; next to an orphan it shows the same merged
  view the next store open would recover, still without writing.
- **Daemon API** (`packages/daemon/src/cliPermissions.ts`). `GET /api/cli-permissions` lists each CLI's preset,
  whether it has a Bypass mode (and why not), the stored consent and its state (`missing`, `active`, `revoked`,
  `version_changed`, `capability_changed`, `terms_changed`), the current terms version, and the audit summary.
  `PUT /api/cli-permissions/:cli/preset` with `{ preset: "manual" | "auto" }`. `POST
  /api/cli-permissions/:cli/accept-bypass` with `{ cliVersion, capabilityFingerprint, termsVersion, affirmative:
  true }`. `POST /api/cli-permissions/:cli/revoke-bypass` (an unknown CLI is `400`; revoking with nothing to revoke
  answers `revoked: false`). `POST /api/cli-permissions/audit/prune` with `{ olderThanDays?, maxRows? }` (see Audit
  retention above). `GET /api/cli-permissions/probes` and `POST /api/cli-permissions/probes/prune` with
  `{ olderThanDays?, maxRows? }` (see Probe history above). Every change is a `settings_change` of the user (`provenance: user_direct`, actor
  `desktop_ui`) with fixed words naming the CLI, the preset or the CLI version — never a request body, prompt, token
  or secret — and a refused request writes nothing. The audit and probe-history read and prune routes sit behind the
  daemon's local boundary (own origin, matching `X-Solum-Workspace`, refused while the workspace waits for a recovery choice).

## Landing dashboard summary (#519)

`GET /api/dashboard/summary` (`packages/daemon/src/dashboardSummary.ts`, route in `app.ts`) is the one light read the
landing dashboard makes to be alive: every section is read now from what owns it, and the answer carries only counts,
booleans, provider ids, a preset word and UTC times — `generatedAt`; `forestProposals` (`pending`, `approved`,
`rejected`, `stale?`, `lastDecidedAt?` — the same summary as `/api/forest-proposals/summary`); `modelSuggestions`
(the same non-recording count as `/api/models/suggestions/summary`: `enabled`, `pending`, `byProvider`,
`requiresConsent`, `baseline`, `checkedAt`, `mutedProviders` as a count — the check reads free provider metadata only
and records nothing, so a dashboard that keeps asking cannot swallow a notice); `connections` (`connectedServices`,
`activeGrants`, and `google` — the `googleStatus` read of #600 as counts only: `connected`, `readGrantedCount` (of the
`totalBuiltServices` built Google services), `attentionCount` (`needs_reauth` or `error`), `pickerConfigured` and
`pickedCount`; never the account label or address, a token, the Picker API key or a picked file's name or id, and a
failure of that read takes only `google` to `{ available: false }`); `cliPermissions` (`manual`, `auto`, `bypass`
preset counts, plus the capability probe history summary of #525 Slice 7: `probesCount` and `lastProbedAt` — read
through the pure read-only `listProbeHistory` and direct preset rows without opening `CliPermissionStore`, so the
summary installs or migrates no CLI permission table and counts a legacy one-row-per-CLI table in place; never a CLI
command, CLI version, capability fingerprint, raw probe output or environment); `layouts` (`sidebar` and `dashboard`:
`usedDefault`, `updatedAt`); and `taskRouting` (the routing audit log as `total`, `last24h`, `last7d` and
`lastDecidedAt`). It never returns a page path, a page or proposal text, a task title or body, a record id, a token,
a secret, an account address or an agent name. Each section is isolated: a store that cannot be read takes only its
own section to `{ available: false }` (with no error text) and the rest of the answer is still `200`. A plain `GET`
behind the same local boundary as every `/api/...` route — own origin, matching `X-Solum-Workspace`, not while the
workspace waits for a recovery choice — and it needs no `X-Solum-Request` header because it changes nothing, starts
nothing and is not audited.

## Widgets of the user's own (#768, #770)

A widget is a [description](widgets.md) in One DB (`dashboards`, with a `version`; `packages/core/src/widgets/`). It holds
no permission: it can read only what its fixed list of queries can say, and do only what the user presses.

- **What stays local.** A complete request for a supported card can produce the same preview directly in Home and its
  floating chat. Solum skips the model for that request. The usual chat history and on-device settings still apply.
  The usage part reads aggregate counts from this workspace, grouped by model or day if requested. Those values stay
  out of the description, conversation and model input.
- **What a model may do.** In a direct message on Home it can say that the message is about a widget (`consider_widget`).
  Then a second request gets only that message, the day and, for a change, the description that is there: no record, no
  value of the widget, no history, no older wish (`packages/daemon/src/homeWidgets.ts`). Its answer is checked by
  `readWidget`, and what is wrong goes back to it, three rounds at most. The result is a proposal in the turn of the chat
  and no widget. What left the computer is in the list under Usage, as the message and “The widget to change”.
- **What counts as the yes.** Only the button in the app: `POST /api/widgets` and `PUT /api/widgets/:id`
  (`packages/daemon/src/widgetRoutes.ts`). A change names the version that was seen (`seen`), and is refused with 409 when
  that is not the present one, or when the new description shows or does more than the old one (`widgetAdds`: other
  records, more lines, another part, a usage period or grouping, a check box, a button) and the request does not say that this was on the screen
  (`agreed`). No agent over MCP, no messenger, no plugin and no paired device can add, change or see a widget.
- **Restoring a matching card.** The preview can offer **Show** for a hidden card. The app sends
  `PUT /api/layouts/dashboard?show=<card id>` with the description and, for a custom widget, its id and last-seen version.
  Solum checks the match and updates visibility in the latest layout. Incognito blocks this action.
- **What leaves a widget.** `widgetValues` reads of a record only its id, title, kind, status, priority and times, and gives out
  the id, the title, one time and whether it can be checked off. A test holds that no text, tag or place of a record is
  in it. Captures are no kind that a widget can ask for. A proposal from a message that stays on this computer is
  neither gone on with nor changed by a model elsewhere.
- **What a press does.** A check box is the edit `status: done` of an open task, as the user (`desktop_ui`), with a receipt
  for Undo in the history of the record. **Write a note** opens the quick note. A question goes into the field of the chat,
  and only the user sends it.
- **Incognito** adds or changes nothing that comes from a chat. What is done by hand on the first screen is kept.

## Workspace layout presets, reset, export and import (#518 sidebar, #519 dashboard)

The workspace sidebar and landing dashboard layouts stay on this computer in `workspace_layouts` (not synced)
and are served at `/api/layouts/sidebar` and `/api/layouts/dashboard` (`packages/daemon/src/layoutRoutes.ts`,
routes in `app.ts`): `GET` returns the stored layout restored safely with `usedDefault`, `repaired`, `ignored` and
`updatedAt`; `PUT` validates it strictly and refuses with 400 a wrong shape or version or a layout that removes a
protected sidebar page (Home, Connections, Security) or the dashboard's live-activity card — hiding either is kept
and accepted; `DELETE` removes the stored row so the default applies again. The desktop app arranges the sidebar in
Settings → Appearance and the dashboard on its cards, both with `PUT`. It never removes a
dashboard card of Solum's own, so a kind that a stored layout does not have is one of a later version and is shown at its usual place
(`completeDashboardLayout`; hidden when the layout has only the live-activity card, as `minimal`). A card of the kind `widget` names a widget of the
user's own by `widgetId`. Whether that widget is there is said only by `dashboards` (below): the app leaves out a card of
one that is gone and puts one without a card at the end (`withWidgetCards`), so a reset hides or loses no widget.

Once somebody has moved or resized a card (#945), each card has a `place`: how far across the row it stands and how wide it is, as shares
of the row, and its height in pixels if it has one of its own. How far down it stands follows from the order. `narrowPlace` is the same
for a window that is too narrow for the first arrangement, and is there only when somebody has arranged the cards in such a window. The
version is still 1. An app from before that leaves both out when it reads the layout and shows the cards in the same order, each with the
nearest number of columns. What somebody changes there is kept without the places. Slice 3 adds:

- `GET /api/layouts/presets` (`packages/core/src/settings/layoutPresets.ts`): read-only. Every built-in preset of
  both kinds — `default`, `minimal` (sidebar: only Home, Connections and Security; dashboard: the live-activity card
  alone, full width) and `focus` (sidebar: the workspace pages and Scheduler, Connections, Security with Rules and
  Usage hidden in place; dashboard: live activity, today's calendar and notes with the other cards hidden in place) —
  with its metadata (`id`, `kind`, `isDefault`) and layout, plus the schema of both kinds (version, limits, allowed
  pages, target kinds and card kinds, protected pages, the live-activity anchor and the export format). It stores
  nothing, changes nothing and is not audited, so it needs no `X-Solum-Request` header.
- `POST /api/layouts/:kind/reset` with `{ presetId?: "default" | "minimal" | "focus" }` (missing or `default`
  removes the stored row so the default applies again; `minimal` or `focus` stores that preset's validated layout)
  returns `{ kind, presetId, layout, usedDefault, repaired, ignored, updatedAt }`. It needs the `X-Solum-Request: 1`
  header (403 without it), goes through the `settings_change` gate as the user's own (`provenance: user_direct`,
  actor `desktop_ui`), and is audited with the kind and preset id only (`workspace layout <kind> reset to
  <presetId>`) — never the layout. An unknown kind, preset id or body field is 400 and changes nothing.
- Version-safe export and import core (`exportLayout`, `serializeLayoutExport`, `validateLayoutImport(kind, raw)`):
  one document `{ format: "solum-layout", formatVersion: 1, kind, layout }` holding the canonical layout. Import
  refuses with a TypeError an unknown key anywhere in the document or the layout, another format or version, a
  document of the other kind, text over 1 MiB, and anything the strict readers or the protected-page /
  live-activity invariants refuse.
- `GET /api/layouts/:kind/export` (Slice 4): returns the stored layout of one kind (the default when nothing is stored
  or the stored value cannot be read) as that export document. It is read-only — no stored row is rewritten, nothing
  is audited and no `X-Solum-Request` header is needed; an unknown kind is 400.
- `POST /api/layouts/:kind/import` (Slice 4) with the export document as the JSON body: reads it strictly with
  `validateLayoutImport` and stores the clean layout as the kind's new layout. It needs the `X-Solum-Request: 1`
  header (403 without it), refuses with 400 — changing nothing — an unknown key anywhere, another format or
  formatVersion, a document of the other kind, a layout over 1 MiB, or a sidebar missing a protected page / a
  dashboard missing its live-activity card. On success it goes through the `settings_change` gate as the user's own
  (`provenance: user_direct`, actor `desktop_ui`) and is audited as `workspace layout <kind> imported` — never the
  layout — before the layout is stored; the other kind is untouched.
