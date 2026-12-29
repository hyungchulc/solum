# Solum for teams and companies

Research for [#159](https://github.com/hyungchulc/solum/issues/159), checked against the code at `80ad300`. Every link was opened on 2026-12-29, see [Sources](#sources-and-their-age).

A statement with a link or a file is a fact from there. **(I)** marks an inference, as are all needed changes and all lessons below. **(L)** needs a lawyer. Nothing here is legal advice.

## Recommendation

Build **one central server for each company, with separate spaces, and leave the personal Solum alone.**

- People ask in Slack or Teams, or in the app, as the owner decided on 2026-12-29 (#159).
- A space is a workspace of its own on that server: database, memory, files and backups. The server opens only the asker's spaces.
- A person's own Solum stays on their computer. They share by sending a copy to a space.
- The server uses the company's API key or a local model, never a personal Claude or ChatGPT login.
- No screen capture or meeting recording for the company server.

**Why.** Nearly every query today reads the whole workspace. A row filter would have to be in each, and one that is forgotten leaks. Separate stores make "denied" the default and reuse what exists (I).

**Where this differs from #159:** the access list is on the space, not on each entry. The block is just as mechanical. Lists on entries can come later.

## What the code is today

| Area | Today | Where (code under `packages/`) |
| --- | --- | --- |
| Reach | `127.0.0.1` only. No password: a local program has the user's authority | `daemon/src/server.ts`, `handle` in `app.ts`, `docs/security.md` |
| Identity | Every REST change is by `desktop_ui`, every MCP call is `agent_service`. No table of people | `UI_ACTOR` in `app.ts`, `MCP_PROVENANCE` in `mcp.ts` |
| Records, chats, settings | No owner and no space. Settings are one list for all | `SCHEMA` in `core/src/db/oneDb.ts`, `conversations.ts` |
| Search | Records: one index. Memory: reads all pages for a query | `recordSearch.ts`, `search` in `memoryForest.ts` |
| Embeddings | `similar` must get **all** pages, because it deletes the vectors of any other | `memory/vectors.ts` |
| Answers | `answerQuestion` searches the whole memory and counts all records, and Solum Local can say those counts | `app.ts`, `modelRouter.ts` |
| Messengers | One chat for each. All its people get answers from the same notes | `channelRuntime.ts` |
| Models | Starts `claude` or `codex` with the login of solumd's own account | `runCli` in `providers.ts` |

Two parts help: `createSolumContext` takes a workspace folder, and `updateRecordIf` refuses an edit when the record has changed.

## The options

- **A.** One central server holds the company's data.
- **B.** Everyone has an install with a copy, and the copies sync.
- **C.** A server, and local copies of the shared part that sync with it.

| Criterion | A. Central, with spaces | B. Installs that sync | C. Hybrid |
| --- | --- | --- | --- |
| 1. Permissions are enforced | On the server, before the model | On each computer, or by keys | Server, then trust in the copy |
| 2. Taking access away | Next request | A copy that is out stays out | Like B for what was synced |
| 3. Offline | No | Yes | Partly |
| 4. Privacy from the employer | Only in the personal app | Best | Good for unshared data |
| 5. Edit conflicts | Refuse a stale edit, as now | Merge logic for all data | Merge logic for shared data |
| 6. Model accounts | One company key | Everyone their own | Both |
| 7. Backup, export, deletion | One place | Every computer | Both |
| 8. Slack and Teams | Natural | Needs a computer that is always on | Natural |
| 9. Operations | The company runs a server | Many computers to support | Both |
| 10. Change to the code | Large | Very large | Largest |

All cells are (I), from the code and the products below.

## What would have to change

| Topic | A. Central | B. Installs that sync |
| --- | --- | --- |
| Identity | A caller for every request in `handle` and `mcp.ts`: people sign in, devices and agents have tokens | Keys for each person and device, and a way to recover them |
| Who sees what | Space membership is checked before a context is chosen | Sharing by key, and new keys when somebody leaves |
| Sync and conflicts | No sync. `updateRecordIf` for every edit, because `updateRecord` overwrites | Change log and merge for more than 30 tables, files and Markdown |
| Search, embeddings | An index for each space, merged by rank, since scores of two indexes do not compare | Each computer builds its own, with its own model |
| Approvals | `authorizeUserAction` takes every REST call as `user_direct`. It needs a role, and the approver bound to what was shown | Two people can decide differently offline |
| Audit | `security_audit` has no reads and can be changed like any table. `sent_requests` and `model_usage` have no person | No complete log exists |
| Keys | Outside macOS, secrets are files with mode 600 (`credentials.ts`). The database is not encrypted ([#16](https://github.com/hyungchulc/solum/issues/16)), so whoever runs the server can read it | End-to-end encryption is possible |
| Updates | The company updates the server, after a backup. Apps check its version. [#134](https://github.com/hyungchulc/solum/issues/134) covers only the desktop app | Old and new versions must sync with each other |
| Backups | Whole workspaces, not encrypted. Members and deletions must be kept outside them, or a restore brings back what was removed | Each person's own task |
| A person's data | `exportNotes.ts` and `recordTrash.ts` know no person. Trash, history, old backups and a connected forest keep copies | A copy on a colleague's computer cannot be recalled |

### What the issue does not say yet

1. **The channel is also a reader.** Everybody in a channel reads an answer to one person. Use direct messages, or only the space that is bound to that channel.
2. **"Revoked on the next query" needs more than SCIM.** Microsoft Entra sends changes [about every 40 minutes](https://azure.microsoft.com/documentation/articles/active-directory-scim-provisioning/). Solum needs its own off switch and a live check at the source.
3. **Slack limits copies.** Its real-time search follows the user's rights, but ["You must not store or copy any of the data"](https://docs.slack.dev/apis/web-api/real-time-search-api). Memory made from such an answer may break that.
4. **Counting denied sources means searching them.** Log which spaces were searched.
5. **A log of questions is employee monitoring too** (I, L). Limit its readers and its age.

### Size (I, nothing measured)

- **5 people:** one process and SQLite should do.
- **50:** probably, but measure. Memory search reads every page, and each question starts a program.
- **500:** do not promise it. SQLite allows [one writer at a time](https://www.sqlite.org/whentouse.html), and one solumd owns a workspace, so no second server can take over.

PostgreSQL has row security, though [table owners normally bypass it](https://www.postgresql.org/docs/current/ddl-rowsecurity.html). It would be a second storage layer, so wait for a measured limit.

## How others do it

| Product | What it does | Lesson |
| --- | --- | --- |
| [Onyx](https://docs.onyx.app/security/architecture/access_controls) | Company search. Filters every search by the user's access list. Copies source permissions on a schedule | Closest to #159. The schedule leaves a gap |
| [Open WebUI](https://docs.openwebui.com/features/authentication-access/rbac/groups.md) | Private until shared with a group. [SQLite for one instance](https://docs.openwebui.com/getting-started/advanced-topics/scaling.md) and small teams | A reasonable start |
| [Mattermost](https://docs.mattermost.com/product-overview/editions-and-offerings) | Central. SSO, compliance export and retention are in paid editions | Companies expect to pay for these |
| [Bitwarden](https://bitwarden.com/help/enterprise-feature-list/) | Self-hosting, SSO, SCIM, event logs, policies. [License file](https://bitwarden.com/help/licensing-on-premise/) with 60 days of grace | A model for the license |
| [AppFlowy](https://docs.appflowy.io/docs/documentation/appflowy-cloud/architecture), [AFFiNE](https://docs.affine.pro/self-host-affine/features/team-license) | AppFlowy runs PostgreSQL, Redis, file storage and a sign-in service. AFFiNE sells seats for self-hosting | Full collaboration is many services |
| [Notion](https://www.notion.com/help/use-pages-offline) | Central, with chosen pages offline. Text merges. For a select property "only one update can ultimately be saved" | Even merging loses edits |
| [Obsidian Sync](https://obsidian.md/help/sync/collaborate) | Up to 20 people in a shared vault, no fine-grained permissions, [no on-premises version](https://obsidian.md/help/teams/sync) | Sync suits small, trusting groups |
| [Anytype](https://doc.anytype.io/anytype/collaborate/collaboration) | Encrypted, roles for each space, "You cannot set permissions on a per-Object basis" | Even here the space is the boundary |
| [Logseq](https://github.com/logseq/logseq/) | New sync in alpha, database version in beta, "data loss is possible" | Adding sync later is hard |

**Sync libraries.** [Yjs](https://raw.githubusercontent.com/yjs/yjs/main/LICENSE), [Automerge](https://raw.githubusercontent.com/automerge/automerge/main/LICENSE) and [Loro](https://github.com/loro-dev/loro) merge documents, [cr-sqlite](https://github.com/vlcn-io/cr-sqlite) merges SQLite rows at 2.5 times slower inserts. All are MIT, which allows use in a closed app (I). None decides who may read. [Keyhive](https://www.inkandswitch.com/keyhive/notebook/) works on that, but is not for production. Look again for one person's own devices ([#189](https://github.com/hyungchulc/solum/issues/189)).

## Model accounts

| Provider and page | What it says |
| --- | --- |
| Anthropic, [Consumer Terms](https://www.anthropic.com/legal/consumer-terms), effective 2025-10-08 | "You also may not make your Account available to anyone else." |
| Anthropic, [Claude Code: Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance.md) | No routing "through Free, Pro, Max, or Ultra plan credentials on behalf of their users". A company may set up its API key "for use by the customer's own authorized users", if the usage is billed to the owner of the key and not resold |
| OpenAI, [Terms of Use](https://openai.com/en-GB/policies/row-terms-of-use/) outside Europe, effective 2026-01-01 | "You may not share your account credentials or make your account available to anyone else" |
| OpenAI, [Services Agreement](https://openai.com/policies/services-agreement/), effective 2026-01-01 | "Customer will not share Account access credentials or individual login credentials between multiple users." |
| OpenAI, [Codex access tokens](https://learn.chatgpt.com/docs/enterprise/access-tokens.md) | A token "represents the ChatGPT workspace user who created it" |

**So** one personal subscription must not answer for several people, and a single business seat should not either (I). A person's own login on their own computer stays.

**Where the terms leave it open:**

- The same Anthropic page says that who offers Claude Code in a product may not "pay for, resell, or intermediate" usage, and that each end user signs in themselves. It is not clear whether that or the sentence on "authorized users" covers a company's Slack assistant. OpenAI's pages above do not mention one. Ask both in writing.
- Slack bars [commercial distribution](https://slack.com/terms-of-service/api) without permission. Ask Slack whether that covers an app that each customer registers for itself.

**In the code:** without a company key, the server must refuse to start a model instead of using the login that it finds. `claude --bare` [does not use a subscription login](https://code.claude.com/docs/en/headless), which could enforce it. That page also says that `--bare` "will become the default for `-p`". The personal app uses `-p`, so watch this for its login too.

## Recording coworkers

- **Korea.** The [Protection of Communications Secrets Act](https://elaw.klri.re.kr/eng_service/lawViewContent.do?hseq=62178) forbids recording a private conversation "between others". The penalty is one to ten years in prison. Solum cannot know whether its user takes part in the conversation (L). Under the [Personal Information Protection Act](https://www.law.go.kr/LSW/eng/engLsInfoR.do?lsiSeq=283839), data needs a legal basis such as consent, and people can [ask for access and deletion](https://assets.publishing.service.gov.uk/media/6373bf7ee90e07285167499b/English_-_Personal_Information_Protection_Act.pdf). Companies with 30 or more employees consult their labor council on ["surveillance equipment for workers"](https://elaw.klri.re.kr/kor_service/lawTwoView.do?hseq=22628). Capture may count as that (L).
- **EU.** The authorities' [Opinion 2/2017](https://uodo.gov.pl/en/file/26) says that consent is "highly unlikely" to be a legal basis at work, and calls regular screen capture disproportionate. People can ask for [a copy](https://gdpr-info.eu/art-15-gdpr/) and [deletion](https://gdpr-info.eu/art-17-gdpr/). High risk needs an [assessment](https://gdpr-info.eu/art-35-gdpr/) first. [Countries can add rules](https://gdpr-info.eu/art-88-gdpr/) for work (L).
- **EU AI Act.** AI that [monitors or evaluates workers](https://artificialintelligenceact.eu/annex/3/#p-annex-3-4) is high-risk, with duties [from 2027-12-02](https://www.whitecase.com/insight-alert/eu-ai-omnibus-enters-force-amending-ai-act), such as [telling workers first](https://artificialintelligenceact.eu/article/26/). Reading [emotions at work](https://artificialintelligenceact.eu/article/5/) is banned, with narrow exceptions (L).
- **Microsoft's choice.** For Recall, administrators ["can't enable saving snapshots on behalf of their users"](https://learn.microsoft.com/en-us/windows/client-management/manage-recall) and cannot see them. Rewind [ended all capture](https://limitless.ai/) in December 2025 after Meta bought its maker.

**Rule for Solum:** captures and recordings never go to a company server, and no admin switch turns capture on. A person can share a summary that they have read.

## Admin controls

Companies expect [spend caps and model limits by role](https://claude.com/resources/articles/giving-admins-more-visibility-and-control-over-claude-usage-and-spend), an [append-only log export](https://learn.chatgpt.com/docs/enterprise/compliance-api.md) and an [allow-list of MCP servers](https://docs.github.com/copilot/concepts/mcp-management) that users cannot override.

- **First:** people and spaces, allowed models, "this server only", allowed MCP servers, a budget for each person, audit export, retention.
- **Later:** SCIM, SAML, legal hold, custom roles, a stream to security tools.

## What not to build now

- Sync, CRDTs or offline copies for teams.
- Access lists on single records, or copies of Drive and SharePoint. Search those live with the asker's own rights.
- PostgreSQL, clusters, or hosting by Solum.
- Capture, recording or activity reports for companies.
- Private spaces on the server. Whoever runs it could read them.
- Memory plugins and command-line MCP servers there. They could read every space.

## Smallest first step

**Named callers.** Each device and agent gets a token with a name, rights and an off switch, and the audit log shows the name. It helps one person already: phones ([#158](https://github.com/hyungchulc/solum/issues/158)) and agents ([#188](https://github.com/hyungchulc/solum/issues/188)) need it. Later, a person is one more kind of caller.

## Order of work

For every row, a test also shows that a normal install listens on `127.0.0.1` only, asks for no sign-in and behaves as before.

| # | Issue | Done when |
| --- | --- | --- |
| 1 | Named callers | A revoked token fails on the next request. The log names the caller. A token cannot approve its own proposal |
| 2 | Company model account | In server mode, no key means no request, also when a personal login exists. Usage and the sent list name the person |
| 3 | Pilot for one team | Slack direct messages over one workspace that all may read. The sender comes from Slack, never from the text. Unknown and outside users get nothing. Two weeks with a real team |
| 4 | Spaces | Two people with overlapping spaces ask the same thing. Tests find nothing from another space in the prompt, sources, counts and tool results |
| 5 | Sign-in and roles | OIDC. One sign-in links a Slack or Teams account, not its name. Owner, admin, member, guest. Switching a person off counts at once |
| 6 | Approvals by role | An editor of that space approves exactly the text shown. A changed page needs a new yes |
| 7 | Memory from answers | It goes only to a space whose members could all read every source. Otherwise it is not saved |
| 8 | Audit and retention | Asker, spaces, sources, model and tools for each question. Export. Old entries go on time |
| 9 | A person's data and backups | Export and delete by person. A restore brings back no membership and no deleted person |
| 10 | Live search in Slack or Drive | Access removed at the source is gone on the next question. A failed check means no result |
| 11 | Admin screens and policy | The first list above works. Members see what is managed |
| 12 | Server package | Container, documented proxy, update with backup and way back, load test with 5 and 50 |

3 needs only 2, because everybody in it may see everything. Do 4 to 9 before a second team shares the server.

## Questions for the owner

1. Is there a real first company or team, how large, and in which country?
2. Slack or Teams first?
3. Are spaces enough to begin with, instead of an access list on each entry? And no private spaces, capture or recording on the company server?
4. Who asks Anthropic, OpenAI and Slack in writing about the open points above?
5. The company license: what does it cost, what happens when it ends (reading and export should go on), and who writes it? `LICENSE` requires a separate written one, also for the pilot, and the repository has no text for it.
6. Who supports a company when its server fails, and what is promised?
7. Is there a budget for a lawyer for Korea and the EU before a paying company uses it?

## Sources and their age

The fetch tool gave some pages as stored copies. Older than a week: cr-sqlite and Claude admin controls (10-28), Loro (10-31), Compliance API (11-16), the older translation of the Korean privacy act (12-07), Recall (12-08), Codex access tokens (12-12), Logseq (12-20). Without a date: Entra, Rewind, the AI Act update. Read these again before you decide on them.

- Read in the full text: Anthropic, Yjs, Automerge. Other quotes come from the fetch tool's reading of the page.
- The Korean laws were read in unofficial translations. The labor council text is from 2007, and a newer one exists.
- Not checked: prices, OpenAI's terms for Europe, the laws of single EU countries and other regions.
