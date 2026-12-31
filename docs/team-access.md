# Who may read what on a shared server

A first part of [#159](https://github.com/hyungchulc/solum/issues/159): the access control for a company that runs one central
Solum, as [decided on 2026-12-29](https://github.com/hyungchulc/solum/issues/159#issuecomment-8171899142). It is code in
`packages/core/src/team/` with tests. **No chat reaches it yet**: solumd exposes the stored policy and keys as admin routes
(`/api/team/rbac`, Slice 4) and a team search through the real question (`POST /api/team/search`, Slice 7), but no chat
reaches `team.ask`, so there is no server for a team to use yet, and the other routes still let any local caller read everything.

A personal workspace has none of this. The tables are made by `Team.setUp` (and an older team is given the tables and columns added since when
`Team.of` opens it) and by nothing else, `Team.of` answers null without them, and no other code asks for them, except for a restore and an
export, which look whether they are there.

## The rules

| | |
| --- | --- |
| **Who** | A person, by the channel and the id there, which a front end has verified (`link`). A name in a message is never looked at. One id belongs to one person. Unknown, unlinked or switched off: nothing |
| **List** | On a source and on an entry: persons, groups or everyone in the company, to read or also to write. Not listed means nobody |
| **Entry** | A One DB record (`record:id`), a memory page (`page:memory:path`) or a tool (`tool:name`) |
| **Narrowest wins** | Somebody has to pass the list of the source **and** the list of the entry's own when it has one, **and** everything that it was made from |
| **Source system** | With a `system` on the source, that system is asked too (`check`), at the start of each question and again before a request or an answer goes out |

A deleted record keeps its list, so it does not come back with other rights. The same path in another memory folder is another page.
`index.md` and `log.md` of the wiki cannot be listed, because Solum writes the titles and paths of all pages into them.

## The one entrance

`team.ask({ channel, id, agent })` opens a question. Everything for the asker goes through what it returns:

- `prompt(question)` searches, asks the source systems behind the hits again, reads the texts under the rights of that moment and builds
  the request. Null when there is nothing, also for somebody who is not known: then no model is asked.
- `search`, `read`, `count`, `tools` and `mayUse` are what a model may call meanwhile. `mayWrite` says whether somebody may change an entry.
- `stillAllowed()` is for the moment before a request is sent. It does not wait for anything.
- `answer(reply, prompt, model)` marks the citations. It gives null when a right to anything that was given out is gone by then.
- `remember` proposes a memory page, `team.log` is the log, and `logId` is the question's own `team_log` row.

**Before ranking, counting and cutting.** The rights are a condition in the SQL of each query (`readable` in `team.ts`), so they are
those of that moment, and nothing keeps a copy. Beyond that:

- The scores of the search index weigh a word by all records in it, so they would tell of hidden ones. `RecordSearch.searchAmong`
  takes only the matches from the index and ranks them by the texts that this person may read. The normal search is as before.
- Memory pages are left out by path before a page is read (`only` in `MemoryAdapter.search`). Links lead only to pages that are left.
- After every wait the rights are looked at again, before anything is given out.

A test compares each answer with that of a second server that never had the hidden entries. They are the same, byte for byte, in every
search mode. A refused id and a missing one both give null.

**A source system.** Each answer is stored with the time of the question, and the later question wins, whichever is answered first. A
failure, no answer within 5 seconds for all sources together, or anything but `true` is stored as a no. Inside a question a yes counts
for 60 seconds.

## The roles and groups of the asker

A question can also carry the company policy of [#159](https://github.com/hyungchulc/solum/issues/159#issuecomment-8171899142):
`team.ask(caller, { rbac: { principal, policy } })`, with the `principal` that a front end verified and the rules of
`security/retrievalRbac.ts`. It is a second gate in front of every candidate of that question, and it runs where the candidates are
collected — so what it keeps back is in no ranking, no count, no request and no citation (`retrievalGate.ts`).

A team also **stores** the policy and the role and group keys of each person, so a question gets the gate without passing `rbac`:

- `saveRetrievalPolicy(id, policy)` stores a policy under an id, checked by the same reader the filter uses, and makes it the active
  one; every save of the same id raises its `revision`. `retrievalPolicy()` is the active policy or null, `setRetrievalPolicyActive`
  switches one on or off, and `deleteRetrievalPolicy` removes it. One policy is active at a time.
- `setMemberships(personId, { roles, groups })` stores the role and group keys of one person (normalized as the filter reads them);
  `memberships(personId)` reads them and `clearMemberships` takes them away. Both lists empty removes the mapping.
- `team.ask(caller, opts)` takes an explicit `opts.rbac` and also loads a stored policy when one is active. **When both are there,
  a candidate has to pass both**: a looser explicit `rbac` cannot open what the stored policy keeps back, and an explicit one that
  denies keeps a candidate back even where the stored policy allows it. Either one malformed, or an empty principal of either, keeps
  everything back. Only with no stored policy active (or every policy switched off) does an explicit `opts.rbac` decide alone, as
  before. A policy is resolved again at every operation of the question, so a save, a switch-off or a removed key applies at once,
  also to a question that is already open.
- With a stored policy on and no role or group key for the caller — or a caller the team does not know — the principal is empty and
  **everything is kept back**: there is no way around the policy by being unlisted.
- With no stored policy, or every policy switched off, and no explicit `rbac`, a question reads exactly as before. A stored policy
  that cannot be read back denies everything, so a damaged row never opens a question.

- A record is matched by its **tags**. A record has no folder, so a policy that names folders keeps every record back.
- A memory page is matched by its **path** in the memory and by the **tags of its YAML front matter** (`tags: [a, b]`,
  `tags: a, b`, or a `- a` list below `tags:`, read with the same `tagsOfPage` helper that Memory Forest read grants use). A page
  without a front matter block carries `tags: []`: a rule that names a tag does not match it, while a rule that allows by role can.
  A front matter that cannot be read back — no closing `---` inside the first 200 lines or 16 KiB, a tab indent, a `tags` value in
  another shape (a mapping, a `|` block), or a tag that is empty, carries a control character or is longer than 100 characters —
  counts as malformed and keeps the page back for **everybody**, the CEO included; it never passes as a page without tags.
- A gate that names tags reads the front matter of every page the asker may read before the memory searches, so a page it keeps
  back is in no ranking, score, count or request. A gate that names paths alone reads no page for it.
- A memory that gives out no list of its pages (`outlines`) cannot prove a page's tags before a search ranks it, so a search
  gated by tags brings no page back from it; a page read by its id is still decided by its own front matter.
- Only the number of what was kept back is left, in the log's `held`; no id, title or text of it is given out or written down.
- Without a policy a question reads exactly as before. A policy that cannot be read, or a principal with no role and no group, keeps
  everything back: nothing is retrieved, counted, read by its id or put into a request.
- With a policy on, `count` reads the tags of every record the person may read instead of asking the database for one number.
- A search reads the stored policy, the person's stored keys and an explicit gate again after its searches are awaited; if any of them changed meanwhile, nothing that search found goes out (fail-closed).

A search over 2,000 pages with a folder policy took 73–91 ms against 108–130 ms without one, because the pages it keeps back are not
read; the decision itself took about 9 µs per page. A policy that names tags reads the front matter of every readable page first,
so its search is slower than one that names paths alone.

The daemon serves the stored policy and keys to the app over `/api/team/rbac` (Slice 4):

- `GET /api/team/rbac` answers the active policy, every stored policy with its id and revision, and the stored role and group keys of
  each person as `{ teamEnabled, policy, policies, memberships }`. A read: the managed owner request is needed, no audit entry is written and nothing is stored. A personal
  workspace (no team) answers `{ teamEnabled: false, policy: null, policies: [], memberships: [] }`. It probes `sqlite_schema`
  and SELECTs directly instead of going through `Team.of`, so a legacy team workspace made before the #159 tables installs
  nothing and answers `{ teamEnabled: true, policy: null, policies: [], memberships: [] }` with its schema untouched.
- `PUT /api/team/rbac/policy` with `{ id, policy }` saves a policy as the active one (revision +1 on every save of the same id);
  `POST /api/team/rbac/policy/active` with `{ id, active? }` switches one on (it becomes the only active one) or off;
  `DELETE /api/team/rbac/policy/:id` removes one.
- `PUT /api/team/rbac/memberships/:personId` with `{ roles, groups }` stores one person's keys (both lists empty removes the mapping);
  `DELETE /api/team/rbac/memberships/:personId` removes them.
- Every route here — the status read, the dry run, the writes and the search-as preview — needs the same managed,
  exact-workspace owner authorization that sensitive Task and recovery routes require (#607): a verified managed transport,
  `X-Solum-Request: 1`, the exact `X-Solum-Workspace` header of the managed workspace, and the workspace of the open
  database. An unmanaged server, a browser page, another website, a stale workspace, a recovery-only workspace or a shared
  caller is refused (403/409/503, or 401 from the managed gate without its proof) before any policy, person, content,
  log or schema is read or written. The tests use an explicit synthetic managed-verifier fixture; there is no production
  bypass.
- Every write also needs a team in the workspace (409 in a personal workspace). A malformed policy, id or key list is 400
  and changes nothing; an unknown policy or person is 404. Each change is audited as the user's own `user_direct`
  `settings_change` naming only the policy id and the revision it gets, or the person id — never the policy document or
  the role and group key values. Deleting keys that are not stored is a no-op and is not audited.
- `POST /api/team/rbac/evaluate` is a **dry run** of the retrieval gate (Slice 6): with `{ policy?, principal?, personId?, items }`
  it answers `{ results: [{ id, allowed, reason }], allowedCount, deniedCount, policySource }` — one decision per item, in the
  caller's order. `items` is at most 100 candidates, each `{ id, path?, tags? }` and nothing else (a `title` or any extra field is
  400). `policy` left out uses the active stored policy; `policySource` is `"provided"`, `"stored"`, or `"none"` when no policy is
  in effect, and then a well-formed item passes (`Allowed: no retrieval policy is in effect.`) as a question with no gate does.
  `principal` (`{ id, roles, groups }`) or `personId` (the stored role and group keys of that person, as a question reads them)
  names the asker — give exactly one. It is **pure**: nothing is stored, changed or audited, no question is logged, and no record or
  page is read; each candidate is decided only by the id, path and tags the caller passes for it. It needs `X-Solum-Request: 1`
  and the managed owner request (#607; 403 without them). A malformed provided policy, an unknown body or item field, an item without a text id, a wrong field type or more than 100
  items is 400; item metadata the filter refuses, an empty principal, a person without stored keys (or switched off) and a stored
  policy that cannot be read back are fail-closed denials. An unknown `personId` is 404; a workspace with no team answers 409 for
  `personId` but still evaluates a provided policy and principal without creating any team table. It uses the same read-only
  probes as `GET /api/team/rbac` and installs no team schema either: on a legacy team workspace the stored policy is `none`, the
  person's keys are empty and the schema is left as it was.
- `POST /api/team/search` is the first route that reads through the real `team.ask(caller)` question (Slice 7): body
  `{ personId, query, limit? }` (`limit` default 10, clamped to 1–50) with the header `X-Solum-Request: 1` and the
  managed, exact-workspace owner request (#607; 403 without it) answers `{ hits, heldCount, policyId, policyRevision }`.
  The question is opened as one of the person's verified
  channel identities (the first by channel and id) and its log row carries `agent` `team_search_preview`, so `team.ask`
  itself loads the stored policy and the person's keys, applies the lists and the policy gate before any ranking and
  leaves its own `team_log` row — the route copies no filter and calls no model. `hits` (pages
  first, then records) are bounded to `limit` in all before the question records what it gave out, so the response ids
  and the log's given ids are the same; `heldCount`, `policyId` and `policyRevision` are read from that question's log
  row, and no id, title, path or text of what was kept back appears in the answer. The owner's preview also leaves one
  `security_audit` entry with action `team_search_preview`, actor `workspace_owner` (distinct from the simulated
  person), the simulated person id, the stored policy id and revision and the exact ids that were returned — never an
  id, title, path or text of what was kept back. **This is the local workspace
  owner's search-as preview**, behind the managed owner transport and the exact workspace proof only: `personId` comes from the
  body, so this preview path must not be put on a shared transport as a member API (a member's own search uses the
  server-bound session path below); the log row names the simulated target as its person and the preview with its agent. A personal workspace (no team) is 409, an unknown `personId` is 404 and a
  malformed body or limit is 400. A switched-off person, one with no linked identity and, under an active policy, one
  with no role or group key reads as nobody and gets 0 hits (fail-closed); a stored policy that cannot be read back
  keeps everything back as everywhere else. With no policy in effect `policyId` and `policyRevision` are null.

**Server-bound member identity (#607).** A verified channel sender can be exchanged for an opaque, server-side member
session token (`MemberSessionStore` in `packages/core/src/team/memberSession.ts`): the person is resolved from the
verified channel identity (`resolveVerifiedChannelPerson`, read-only probes, no DDL) and the session binds that active
person. Only a SHA-256 hash of the token is kept, in the daemon's memory; sessions expire (12 h by default, 7 d at most)
and can be revoked per token, per session id or per person. Every resolution re-reads the workspace and fails closed on
an expired, revoked or unknown token, a switched-off person, an unknown, duplicated, missing or re-linked identity, a
workspace without a team, or another workspace's database — with a fixed reason that echoes no token, person, channel
id or name. The store is reachable only from server code: there is no HTTP sign-in route, and real SSO or a shared
transport is still out of scope.

`POST /api/team/search` with the header `X-Solum-Member-Session: <token>` is a **member's own search**: the server
resolves the session to its bound active person and opens `team.ask` as that person's verified channel identity (log
agent `team_search_member`). A body `personId` naming anyone else is refused with 403 before any lookup, question, log
or audit entry (cross-member impersonation); a body `personId` equal to the bound person is ignored. An invalid,
unknown, expired or revoked session is 401; a switched-off, ambiguous or unbound identity is 403; a personal workspace
is 409. One `security_audit` row is written with action `team_search_member`, actor `team_member`, the session id, the
bound person, the stored policy id and revision and only the exact returned ids — never the token and never what was
kept back. A member session is never an owner: presenting the header on any `/api/team/rbac*` admin route is 403 even
with the managed owner proof, so a member cannot read or change the policy, the memberships or the dry run. Without the
member session header, `POST /api/team/search` is the managed owner's preview exactly as before.

## Memory from an answer

The page is for whoever may read **everything that was given out** for the question, since nobody can tell what of it a model has used.
That is a reference and not a copy of the lists: when somebody loses one of the sources, they lose the memory with it. When nobody may
read all of it, it is for nobody. With no source, it is for the asker alone. A list on the page itself can only narrow it. The asker and the agent are noted.

It is a proposal, with the yes that every page of an agent needs. Its list is there before the page is. Solum picks the path, because
"this path is taken" would tell of a hidden page.

## The log

One row for each question: time, person, channel, agent, model, the tools that were used, the ids of what was given out and **how many**
were held back. With a stored policy in effect the row also names its id and revision (`policy_id`, `policy_revision`) — also when
the question passed an explicit `rbac` beside it. A question with only an explicit `rbac` and no stored policy has neither. No
question, answer, title or text, and no id, title or text of what the policy kept back. Held back are records that match the words,
memory pages that were left out unread (all of them, matching or not), tools that were not offered, and refused ids of entries that
exist. The number is only in the log, never in what the asker or a model gets.
An unknown caller has a row without a person. A page id has its path, which can say something, so the log is for administrators.

## Export, removal and restore

- **Export of everything:** people, identities, groups, sources, lists, the role keys of each person, the stored policies and the log go out as they are. What a source system last said stays behind.
- **Removal:** everything is in `solum.db`, so it goes with the workspace. There is no new place on the disk.
- **Restore:** somebody reads only what **both** the backup and the workspace of before let them read. The backup alone would give back
  what was taken away since. The workspace of before alone could open an older text to people for whom it was not meant. An entry
  whose source changed in between, or that got or lost a list of its own, is for nobody until somebody lists it again. If there was no team
  before, or its database is damaged, nothing says what was taken away, so every person is switched off. Look at the lists before you switch them on.
  The role keys and the stored policy follow the same rule: a policy that only the workspace of before had stays, one that only the
  backup had stays with the role keys of the backup, and two that differ leave **nothing** retrievable until somebody saves a policy
  again. With the same policy a person keeps their role keys only where the workspace of before had the same.

## What it does not do yet

- No sign-in, Slack, Teams, company directory, admin screen, roles or quotas. `Team` itself trusts its caller: who may change lists is not checked, and such changes are not in a log.
- **Only this entrance filters.** Chat, the MCP server, jobs, exports and the other routes of solumd still read everything; only `team.ask` and `POST /api/team/search` filter. A server for a team must not offer them. The team admin routes require the managed owner proof and refuse a member session, and `POST /api/team/search` binds a member's verified session token server-side (above). There is still no real member sign-in, SSO or shared transport: no HTTP route issues a member session, and the preview path (`personId` in the body) remains the local owner's. A real shared server must add the verified front end that issues sessions and must not expose the other, unscoped routes.
- The front end has to verify who writes, and must show an answer only to the asker. Everybody in a shared channel would read it, and that is not checked here.
- No earlier messages of a chat go into a request, and nothing keeps answers. Whoever adds that has to check their sources again.
- `answer` and `stillAllowed` can only keep back what has not left yet. What a model or a person has read stays read.
- A list has no deny and a source has no source above it. An entry has one source. Roles and groups are a second gate in front of a
  question: a policy and the role keys of each person can be stored, loaded and changed over `/api/team/rbac`, but there is no admin
  screen yet, and nothing checks who may change them beyond the app's own local request (header and local boundary) and the audit
  entry. Only one policy is active at a time; there are no per-group policies or quotas.
- A page's tags are read from a top-level `tags` key in its YAML front matter only, in the forms named above and inside the first
  200 lines / 16 KiB. Nested YAML or another tag syntax keeps the page back instead of being guessed.
- Attachments, links between records and bookmarks are not given out at all. Tools: whether one may be used, not what it answers. That needs the rights of the asker at the tool.
- Search by meaning (embeddings) is off here, because its vectors are kept for all pages together. An Agent Memory Forest finds nothing here, because its own program ranks over all pages. The search of a plugin is not used either; its pages are read one by one.
- Of more than 1,000 readable matches, only the newest 1,000 are ranked.
- The time that an answer takes is not hidden, and it depends a little on how much there is.
- Whoever runs the server can read the database. The log is an ordinary table: nothing stops an administrator from changing it, and nothing removes old rows. Think of employees' rights before you keep it.
- With 50,000 records, 100 sources and 50 people on the development computer, a search took about 0.3 seconds and a request 0.6. Nothing larger was measured, and no memory with many pages.
