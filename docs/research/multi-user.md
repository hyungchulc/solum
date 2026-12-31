# Solum for teams and companies

Research for [#159](https://github.com/hyungchulc/solum/issues/159), checked against the code at `80ad300`. Every link was opened on 2026-12-29, see [Sources](#sources-and-their-age).

A statement with a link or a file is a fact from there. **(I)** marks an inference, as are all needed changes and all lessons below. **(L)** needs a lawyer. Nothing here is legal advice.

## Recommendation

Build **one central server for each company, with an access list on every entry, and leave the personal Solum alone.** The owner [decided the access rules](https://github.com/hyungchulc/solum/issues/159#issuecomment-8171899142) on 2026-12-29.

**The target, as decided:**

- Every memory entry, document, page, connector and tool has an owner and an access list of people, groups, roles and projects. Rights of a source system are inherited and checked again at query time.
- The server filters by the asker's rights **before** retrieval. What is denied never reaches the model.
- The asker's identity is verified by the channel, never read from the message. Unknown people get nothing.
- What is written from an answer gets the narrowest list of its sources.

**Around it (I):**

- Separate stores for spaces (each a workspace of its own) are one more wall against one forgotten filter. They do not replace the lists. One such store is the shape of the [first pilot](#the-first-pilot).
- A person's own Solum stays on their computer. They share by sending a copy.
- The server uses the company's API key or a local model, never a personal login.
- No screen capture or meeting recording for companies by default.
- Nothing is deployed before the owner has approved its scope.

**The hard part.** Nearly every query today reads the whole workspace. Each has to learn who asks, see [Lists on entries](#lists-on-entries-where-the-code-has-to-change).

The access control itself (lists, reading for an asker, memory from answers, the log) is in the core since then, and nothing uses it yet: [team access](../team-access.md). The tables below describe the code before it.

## What the code is today

| Area | Today | Where (code under `packages/`) |
| --- | --- | --- |
| Reach | `127.0.0.1` only. No password: a local program has the user's authority | `daemon/src/server.ts`, `handle` in `app.ts`, `docs/security.md` |
| Identity | Every REST change is by `desktop_ui`, every MCP call is `agent_service`. No table of people | `UI_ACTOR` in `app.ts`, `MCP_PROVENANCE` in `mcp.ts` |
| Messengers | One or more chats for each. All their people get answers from the same notes | `channelRuntime.ts` |
| Models | Starts `claude` or `codex` with the login of solumd's own account | `runCli` in `providers.ts` |

Two parts help: `createSolumContext` takes a workspace folder, and `updateRecordIf` refuses an edit when the record has changed.

## The options

**A:** one central server holds the data. **B:** everyone has an install, and the copies sync. **C:** a server, with synced local copies of the shared part.

| Criterion | A. Central | B. Installs that sync | C. Hybrid |
| --- | --- | --- | --- |
| 1. Permissions are enforced | On the server, before the model | On each computer, or by keys | Server, then trust in the copy |
| 2. Taking access away | Next request | A copy that is out stays out | Like B for what was synced |
| 3. Offline | No | Yes | Partly |
| 4. Privacy from the employer | Only in the personal app | Best | Good for unshared data |
| 5. Model accounts | One company key | Everyone their own | Both |
| 6. Slack and Teams | Natural | Needs a computer that is always on | Natural |

All cells are (I). B and C are also the larger change to the code. Only A can do what was decided: in B and C a copy leaves the place where the lists are enforced.

## Lists on entries: where the code has to change

"Today" is from the files, the last column is (I). Paths are under `packages/`.

| Place | Today | What lists need |
| --- | --- | --- |
| Stores: `core/src/db/oneDb.ts`, `conversations.ts`, `savedViews.ts` | No owner, no list | Owner, source and list for every row, also files, chats, trash and history. No list means nobody |
| Memory pages: `core/src/memory/memoryForest.ts` | Markdown files | The list is kept outside the page, or an editor of it could change it |
| Reads: `getRecord`, `listRecords`, `countRecords`, widgets in `oneDb.ts` | Any caller, all rows | The caller as a required argument, and the filter in the SQL, before `LIMIT` and `COUNT` |
| Record search: `recordSearch.ts` | One index. `bm25` scores count all records | Filter before ranking. Score by readable entries only, or scores hint at hidden ones |
| Memory search: `memoryForest.ts`, `memoryHub.ts` | Reads every page, then ranks | Filter the paths before a page is read |
| Embeddings: `memory/vectors.ts` | `similar` needs **all** pages and deletes the vectors of any other | Split cleaning up from searching. Compare only readable pages |
| Caches: `saved_search_hits`, stored context of chats | Kept and shown again | Check again on every read. Any new cache has the caller in its key |
| Answers: `answerQuestion` in `daemon/src/app.ts`, `recordAnswers.ts`, `captions/answer.ts` | Whole memory, counts of all records | The caller goes all the way down, counts included |
| MCP: `daemon/src/mcp.ts` | Each agent reads all | An agent acts for a named person, with no more than their rights |
| Connectors and tools: `mcpServers.ts`, `chatTools.ts` | One permission for each tool, for everybody | A list for each connector and tool, and the asker's own rights at the source |
| Memory writes: `proposeWrite`, `commitWrite` | An agent may leave `evidenceRefs` out | The server records the sources itself and intersects their lists |
| Jobs: `scheduler.ts` | Run over everything | A service identity with its own list, and output as narrow as its sources |
| Backups: `backup.ts`, `restore.ts` | Whole workspaces | Lists travel with entries. Rights taken away since are applied before a restored server answers |

One filtered way to read, which refuses a call without a caller, is safer than a filter in each query (I).

## Other changes

| Topic | Needed (I) |
| --- | --- |
| Approvals | `authorizeUserAction` takes every REST call as `user_direct`. It needs a role, and the approver bound to what was shown |
| Audit | `security_audit` has no reads and can be changed like any table. `sent_requests` and `model_usage` have no person |
| Keys | The database is not encrypted ([#16](https://github.com/hyungchulc/solum/issues/16)), so whoever runs the server can read it, whatever the lists say |
| A person's data | `exportNotes.ts` and `recordTrash.ts` know no person. Trash, history and backups keep copies |

### What the issue does not say yet

1. **The channel is also a reader.** Everybody in a channel reads an answer to one person. Until the server checks who is in the channel and uses only what **all** of them may read, it answers in direct messages only.
2. **"Revoked on the next query" needs more than SCIM.** Entra sends changes [about every 40 minutes](https://azure.microsoft.com/documentation/articles/active-directory-scim-provisioning/). Solum needs its own off switch and a live check at the source. A failed check means no result.
3. **Slack limits copies.** Its real-time search follows the user's rights, but ["You must not store or copy any of the data"](https://docs.slack.dev/apis/web-api/real-time-search-api). Memory made from such an answer may break that.
4. **Counting denied sources means searching them.** Count them in the filter, and never show the count to the asker.
5. **A log of questions is employee monitoring too** (I, L). Limit its readers and its age.

### Size (I, nothing measured)

One process and SQLite should do for 5 people, and probably for 50, but measure: memory search reads every page, and each question starts a program. Do not promise 500. SQLite allows [one writer at a time](https://www.sqlite.org/whentouse.html), and one solumd owns a workspace.

PostgreSQL has row security, though [table owners normally bypass it](https://www.postgresql.org/docs/current/ddl-rowsecurity.html). It would be a second storage layer. Wait for a measured limit.

## How others do it

| Product | What it does | Lesson |
| --- | --- | --- |
| [Onyx](https://docs.onyx.app/security/architecture/access_controls) | Company search. Filters every search by the user's access list. Copies source permissions on a schedule | Closest to the decision. The schedule leaves a gap, so check live |
| [Notion](https://www.notion.com/help/use-pages-offline) | Chosen pages offline. For a select property "only one update can ultimately be saved" | Even merging loses edits |
| [Anytype](https://doc.anytype.io/anytype/collaborate/collaboration) | Encrypted, roles for each space, "You cannot set permissions on a per-Object basis" | No model for lists on entries |

## Model accounts

| Provider and page | What it says |
| --- | --- |
| Anthropic, [Consumer Terms](https://www.anthropic.com/legal/consumer-terms), effective 2025-10-08 | "You also may not make your Account available to anyone else." |
| Anthropic, [Claude Code: Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance.md) | No routing "through Free, Pro, Max, or Ultra plan credentials on behalf of their users". A company may set up its API key "for use by the customer's own authorized users", if the usage is billed to the owner of the key and not resold |
| OpenAI, [Terms of Use](https://openai.com/en-GB/policies/row-terms-of-use/) outside Europe, effective 2026-01-01 | "You may not share your account credentials or make your account available to anyone else" |
| OpenAI, [Services Agreement](https://openai.com/policies/services-agreement/), effective 2026-01-01 | "Customer will not share Account access credentials or individual login credentials between multiple users." |

**So** no provider account is shared: one personal subscription must not answer for several people, and a single business seat should not either (I).

**Where the terms leave it open.** Whether it may be sold is separate from whether the code is ready.

- The same Anthropic page says that who offers Claude Code in a product may not "pay for, resell, or intermediate" usage. It is not clear whether this covers a company's Slack assistant. OpenAI's pages above do not mention one. Ask both in writing.
- Slack bars [commercial distribution](https://slack.com/terms-of-service/api) without permission. Ask Slack whether that covers an app that each customer registers for itself.

**In the code:** without a company key, the server must refuse to start a model. `claude --bare` [does not use a subscription login](https://code.claude.com/docs/en/headless), which could enforce it.

## Recording coworkers

- **Korea.** The [Protection of Communications Secrets Act](https://elaw.klri.re.kr/eng_service/lawViewContent.do?hseq=62178) forbids recording a private conversation "between others", with one to ten years in prison. Solum cannot know whether its user takes part (L). Companies with 30 or more employees consult their labor council on ["surveillance equipment for workers"](https://elaw.klri.re.kr/kor_service/lawTwoView.do?hseq=22628), which capture may be (L).
- **EU.** The authorities' [Opinion 2/2017](https://uodo.gov.pl/en/file/26) calls consent at work "highly unlikely" to be a legal basis, and regular screen capture disproportionate. High risk needs an [assessment](https://gdpr-info.eu/art-35-gdpr/) first (L).
- **EU AI Act.** AI that [monitors or evaluates workers](https://artificialintelligenceact.eu/annex/3/#p-annex-3-4) is high-risk, with duties [from 2027-12-02](https://www.whitecase.com/insight-alert/eu-ai-omnibus-enters-force-amending-ai-act) (L).
- **Microsoft's choice.** For Recall, administrators ["can't enable saving snapshots on behalf of their users"](https://learn.microsoft.com/en-us/windows/client-management/manage-recall).

**Rule for Solum:** a company server takes no captures or recordings by default, and no admin switch turns capture on for somebody else. Anything more needs its own approved scope and a lawyer.

## Admin controls

Companies expect [spend caps and model limits by role](https://claude.com/resources/articles/giving-admins-more-visibility-and-control-over-claude-usage-and-spend), an [append-only log export](https://learn.chatgpt.com/docs/enterprise/compliance-api.md) and an [allow-list of MCP servers](https://docs.github.com/copilot/concepts/mcp-management) that users cannot override.

Build people, groups and access lists, allowed models and MCP servers, budgets, audit export and retention first. SAML, legal hold and custom roles can wait.

## The first pilot

It has no lists on entries yet, so it is expressly limited:

- One team, one separate store. **Every member may read every imported source**, and somebody responsible confirms that for each import.
- No connector to a restricted source, and no tool that reaches one.
- Direct messages only. No replies in shared channels until the checks of membership and caller, and the intersection of all recipients, are proven by tests.
- The sender comes from Slack or Teams, never from the text. Unknown and outside users get nothing.

## What not to build now

- Sync or offline copies for teams, clusters, hosting by Solum, or activity reports.
- Memory plugins and command-line MCP servers on the company server. They could read every entry past the lists.

## Smallest first step

**Named callers.** Each device and agent gets a token with a name and an off switch, and the audit log shows the name. Phones (#158) and agents (#188) need it too.

A token says **who** calls. It is not authorization: what the caller may read comes from the lists. It also does not open today's endpoints to the outside: they trust any local caller with everything and stay on `127.0.0.1`. Remote access gets its own entrance, after sign-in and the lists.

## Order of work

For every row, a test also shows that a normal install listens on `127.0.0.1` only, asks for no sign-in and behaves as before.

| # | Issue | Done when |
| --- | --- | --- |
| 1 | Named callers | A revoked token fails on the next request. The log names the caller. A token alone gives no right and cannot approve its own proposal |
| 2 | Company model account | In server mode, no key means no request, also when a personal login exists. Usage and the sent list name the person |
| 3 | Pilot for one team | The limits above hold in tests. Its scope is approved. Two weeks with a real team |
| 4 | Lists on entries | The [acceptance tests](#acceptance-tests-for-the-target) for prompt, counts, citations, caches and embeddings pass |
| 5 | Sign-in, groups and roles | OIDC and the company directory. One sign-in links a Slack or Teams account, not its name. Switching a person off counts at once |
| 6 | Approvals by role | Somebody with the right to edit approves exactly the text shown. A changed page needs a new yes |
| 7 | Memory from answers | It gets the intersection of its sources' lists. An empty one means it is not saved |
| 8 | Connectors with source rights | One at a time, with rights checked live |
| 9 | Shared channels | Only what every recipient may read, with members read at that moment |
| 10 | Audit and retention | Asker, sources, denied counts, model and tools for each question. Export. Old entries go on time |
| 11 | A person's data and backups | Export and delete by person. The restore test passes |
| 12 | Admin screens and policy | The first controls above work. Members see what is managed |
| 13 | Server package | Container, documented proxy, update with backup and way back, load test with 5 and 50 |

3 needs only 2, because everybody in it may read everything. 4 to 11 come before a second team, or a source that a member may not read.

## Acceptance tests for the target

Two people with overlapping and with disjoint lists ask the same things. For whatever one may not read:

| Where | The test shows |
| --- | --- |
| Prompt | The assembled prompt holds no text, title or file name of it |
| Counts | Totals, widgets and "nothing found" are the same as if it did not exist |
| Citations | No source, link or excerpt points to it. A guessed address answers like a missing one |
| Tools | A denied connector or tool is not offered and refuses a call. Results follow the asker's own rights at the source |
| Caches | An answer, saved search or chat of one person never serves another, and is checked again after a change of rights |
| Embeddings | A denied passage is neither compared nor returned, and adding one changes no score |
| Memory writes | The new entry has the narrowest list of its sources, and others never find it |
| Backup and restore | Lists survive. A restore gives nobody back a right or an account that was taken away since |
| Revocation | It counts on the next request, also in an open chat, a running tool call and a queued job |

## Questions for the owner

1. Is there a real first team for the pilot, how large, in which country, and which sources may all of them read? That is the scope to approve.
2. Slack or Teams first?
3. Who asks Anthropic, OpenAI and Slack in writing about the open points above?
4. The company license: what does it cost, what happens when it ends, and who writes it? `LICENSE` requires a separate written one, also for the pilot, and the repository has no text for it.
5. Who supports a company when its server fails, and what is promised?
6. Is there a budget for a lawyer before a paying company uses it?

## Sources and their age

The fetch tool gave some pages as stored copies. Older than a week: Claude admin controls (10-28), Compliance API (11-16), Recall (12-08). Without a date: Entra, the AI Act update. Read these again, and all provider terms, before you decide on them.

- Read in the full text: Anthropic. Other quotes come from the fetch tool's reading of the page.
- The Korean laws were read in unofficial translations. The labor council text is from 2007.
- Not checked: prices, OpenAI's terms for Europe, laws elsewhere.
