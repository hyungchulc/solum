# Solum Architecture & Owner Decisions

## Owner Decisions (2026-12-28 21:21 KST)

These authoritative owner decisions supersede Phase 1 design drafts:

| # | Decision | Impact on Solum |
|---|---|---|
| 1 | **Product name is `Solum`** | Repo `hyungchulc/solum`, packages `@solum/*`, app identifier `dev.solum.app`. |
| 2 | **Public open-source product from day one** (public open-source and license parts superseded 2026-12-29, see below) | No Mac-only build assumption, no hardcoded personal paths, MIT license, English README for outside users. |
| 3 | **Reprise absorbed into Solum** | No separate Reprise installation required. Solum provides direct migration from existing Reprise DBs/exports and its own capture of the screen on a Mac; search lives exclusively in Solum. |
| 4 | **Pluggable memory with Memory Forest + LLM Wiki** | Default is automatic Memory Forest; Karpathy-style LLM Wiki is a built-in first-class adapter; clean `MemoryAdapter` interface allows plugging in additional systems. Supports connect existing, start new, and cross-adapter migration. |
| 5 | **Nightly maintenance & evals built into Scheduler** | Unified scheduler includes first-class `nightly_maintenance`, `retrieval_eval`, and `answer_eval` job types with single-owner enforcement. |
| 6 | **Public API channel adapters** | Telegram, Slack, WhatsApp, and iMessage connect through clean public-API adapter interfaces. |
| 7 | **First-class drag-and-drop** | Drag-and-drop of files, images, and folders works directly in Chat and One-DB views, storing attachments locally and indexing metadata. |
| 8 | **Grok Bot & multi-agent-service ecosystem** | Solum exposes a standard MCP server so Grok Bot connects cleanly out of the box, with optional Tailscale SSH VM bridge for power users. External agent services (Meta Muse, Pickle, generic MCP/HTTP/CLI agents) plug in through `AgentServiceAdapter`. |
| 9 | **Notion-like One DB + Live Dashboards + Clean UI** | Table, Calendar, Board, and agent-drawn live Dashboard views over one local SQLite DB, styled with Claude/ChatGPT/ORBIT minimalism. |
| 10 | **Provenance Execution Gate** | Only `user_direct` or explicitly `approved_plan` can trigger outbound/mutating actions. Untrusted data (`web`, `mail`, `contacts`, `calendar`, `drive`, `docs`, `sheets`, `slides`, `forms`, `meet`, `tasks`, `message`, `notification`, `ocr`, `file`, `tool_output`, `agent_service`) is blocked by code and covered by automated tests. |
| 11 | **Pre-ingest Exclude App & Exclude Notifications** | Exclusion filters execute before storage or memory ingest. |

## Later Owner Decision (2026-12-29 10:01 KST; license terms tightened 2026-12-29 21:55–22:07 KST)

| Decision | Impact on Solum |
|---|---|
| **Not open source; source stays private until fresh approval** | Supersedes the public open-source and license parts of decision 2; no Mac-only build assumption, no hardcoded personal paths and an English README still hold. As confirmed at 22:07 KST, the GitHub repository remains private with no publication or visibility change until fresh owner approval. |
| **Tightened proprietary license** | `LICENSE` covers both authorized Source and Builds: individuals may self-build from authorized source free for personal, non-commercial use; official packaged/signed/auto-updating installers may be offered separately (free or paid, no price committed in the license); companies and organizations require a separate prior written license from `@hyungchulc` regardless of build method; unauthorized resale, rebranding, repackaging, redistribution (including unchanged copies, modified copies/builds, or paid/free bundles), and hosted service operation are explicitly prohibited; GitHub Terms of Service platform rights (if and when public) and third-party notices remain respected, and the prohibitions in Section 4 are subject to those third-party rights and applicable law. |

## How Models Are Chosen (2026-12-29 10:46 and 11:07 KST, issue 6; the chat changed 2027-01-02, issues 739 and 988)

| Decision | Impact on Solum |
|---|---|
| **In the chat the person chooses, or Quota does** | Provider, model and thinking are three menus. Quota picks whose subscription answers, by the room left until its reset, and never a weaker model because a message looks easy. There is no Auto in the chat, so nothing is judged before an answer. |
| **Workers and jobs choose for themselves** | By the work, which says how strong a model answers and how long it thinks, and by the same room left. What the user has set for a kind of work comes first. |
| **Every connected program counts** | The order is an order and no list of who may be asked. A program is left out only where the user has switched it off. A model with an API key, which costs extra, counts only where it is in the order. |
| **The level of thinking is apart from the model** | A choice of its own in the chat, for each role and in general, with the levels that a program has. One that lacks a level uses the next lower one, or its lowest, and says so. |
| **One main model, others as subs** | The chat has one choice. Workers and jobs have roles: coding, analysis, quick lookup, summarizing, writing and what stays here. |
| **A reset time is a forecast** | A limit ends when the program says so, not only when its stored time comes. Only a whole reading that was taken after the refusal counts. A number that the program itself contradicts gets a growing wait. Antigravity is left out of the look in the background: it gives no time with a refusal, so nothing waits for one, and its maker [does not support asking it in a loop](https://discuss.ai.google.dev/t/policy-clarification-using-agy-p-usage-output-format-json-for-a-personal-local-dashboard-google-ai-pro/203369). |
| **One number for what is left** | Quota, the reserve, Tasks, the footer and the Usage page go by the same newest number of a window, whether it came with an answer or from asking the program. Nobody is asked for the sake of one message, so the reason says when an older number is from. |
| **Use up what is included, and no more** | A reserve (10% unless changed) is kept until a day before a reset. A program at its limit is skipped until the reset, and a name that Claude can bill beyond the plan is refused. Whether a program may go on as paid extra use is a setting of that account, which Solum never changes. A share that nobody reported is called unknown and never shown as a number. |

What was decided while building it: a workspace, a backup or a profile that says Auto or Auto + Quota for the chat has Quota, without a question. A program that stood in the list from the start and was taken off it counts as switched off. When every program is at its limit, the one whose limit ends first is asked all the same, and the answer says so; a job waits instead. "Take turns" is a switch of its own. With "Auto-fallback" off, Quota still begins with who has something left, but never goes on to another program after a limit. Solum has one login for each program, so "which login" means which program. A message that stays on this computer — by the switch, or because Solum picked a model of this computer — is held back unless the models of Ollama say right before the call that it runs here: what cannot be said to be here now is not sent anywhere.

## What Adds Records to One DB (2026-12-30, issue 517)

| Decision | Impact on Solum |
|---|---|
| **The board is the first view** (2027-01-02, in place of "a table comes first") | `defaultRecordView` starts as `last`, and that is the board until somebody uses another view. What spoke against the board was changed in it, see below. |
| **"Made by" is worked out, not stored** | `madeBy` in `recordViews.ts` reads the provenance first, which nobody can choose later, and then what each source writes into its records. It is a filter, an order and, while asked for, a column. |
| **No second switch for a source** | **Settings → Connections → What adds records by itself** says how each source stands and leads to its own switch. |

What had spoken against the board as the first view, and what it does about it now:

- Only tasks have a status that means something. Notes and events begin in *Inbox* or *To Do* and stay there, so these two columns became a long list. The board starts with the tasks, and the list of types says so. A search, a filter, a type that somebody picks, a saved view and every other view look at everything. A new record of another kind is always in sight. Cards show tags, and the date of an event.
- Archived records have no column. The count leaves them out, and a button beside the filters names them and shows them.
- An empty board says once what it is for and has the button for the first task.
- The columns stay beside each other in the smallest window, and scroll sideways in their own area where they do not fit.
- It passes the automated accessibility check and works with the keyboard: cards move with buttons that name the column. The table also has headers that say the order, which a screen reader can go through by column, so it stays one press away and is kept once it was used.

Files that are dropped beside every record get a record of their own, a task on the board of tasks and otherwise a note, as a list of cards does elsewhere. The permanent row that asked for a record first is gone.

What makes records without a press for each one:

| Source | What the record says | A second run | The switch |
|---|---|---|---|
| Calendars and task lists | Provenance `web`, `calendar`, `calendarEvent` or `calendarTask`, and `link` | The same event or task stays one record | Each account, calendar and list, in Connections |
| Paired devices | `device` with its name; the id begins with `device-` | The same note under the same key is saved once | The door, and the right of each device, in Connections |
| App plugins | Provenance `tool_output`, `plugin` with its id | Solum does not compare them unless the plugin gives a key, which an importer always does. A plugin adds only when one of its commands, panels or jobs runs, and an import only what the user has seen | The plugin and its permission to add records, in Connections |
| Agents over MCP | Provenance `agent_service`, and since this change `agent` with the name it gave itself | Each one waits for a yes. The same call within a day does nothing again | The gate, or the MCP server, in Settings |
| Tasks ordered in Home | `taskAdmissionId`, which leads to the plan | The same message makes one task | Settings → Models → Tasks from Home |

Not in this list: messengers and the scheduled jobs of Solum itself make no records. A capture of the screen is a moment: it has its own store beside One DB (`moments`, #957), is seen in the Timeline and found by the search, and is never a record — so no status, priority, due date or tags. A task or a note made from a moment is an ordinary record linked back to it. A record of the user takes the provenance `web` once its words were changed at a calendar server, and then counts as "Another source". A meeting is recorded by itself only for an app that the user has chosen for that. "Make a note" in the chat, quick capture, a recording and an import are started by the user each time, so they count as "You" or "Import". A note from the chat has its way back to the conversation in the chat and not on the record.

## Recording the screen (2026-12-31, issue 11)

| Decision | Why |
|---|---|
| **It works in a build without a paid signature** | The owner has none. The helper checks its place in the app and the line of processes that started it. A team signature is an additional check where one is configured. An ad-hoc build cannot prove who made the files, and macOS asks for the permission again after each new one. |
| **solumd starts the helper, over pipes** | As with the helper for speech. A design with a transport in the app, a private socket into solumd, a key and a native addon was built before and never switched on. It is removed: there is now one path less into the writer, and nothing that another program could inherit. |
| **The yes is its own record** | Not the setting. It names the workspace, the folder on this disk and the time, so a restore, a copy or another computer never begins to record. |
| **Picture and text, of the whole screen in use** | The Timeline is there to show the screen as it was (#955), as Reprise does. The display in use, below the menu bar, is recorded as HEIC at quality 0.85 and a new look is taken every 3 seconds (unless changed); Solum, Notification Center and excluded apps are cut out, a private window anywhere on the display stops the picture, and sound and addresses of web pages are left out. A workspace that said yes to one window is asked once more. |
| **No Accessibility permission** | Secure input tells about password fields without it. Asking for a second, larger permission was not worth the few cases more. |
| **The switch for password fields counts** | On unless the user changes it in the app. Before, the dormant part ignored it. An app that reports a password field all the time could otherwise never be recorded. |
| **No memory pages by themselves** | A page every few seconds would bury the memory. The captures are found by the search and by an assistant that looks for them. |

Accepted: macOS gives the permission to everything that Solum starts, so a tool server or a program of a model could take pictures of the screen while it is given. The settings say so.

## Calls by themselves, and the sound of the others (2026-12-31, issues 13 and 492)

| Decision | Why |
|---|---|
| **The use of the microphone by a known call app is the sign** | Core Audio tells it without a permission. Titles of windows need the permission for the screen and say less, and a calendar says what was planned. It is called a guess everywhere. |
| **The window goes on recording** | It has the one microphone of the app, the bar and the Stop. A native recorder with its own microphone was built before and never switched on. It is removed, with its policy and its consent, so there is one way to record. |
| **Never by itself in a browser** | A browser uses the microphone for more than calls. There the user is asked. |
| **ScreenCaptureKit, and no tap of Core Audio** | For a tap, nobody can ask whether the permission is there: without it there is only silence. |
| **Only the call app, or nothing** | The sound of the whole computer has music, messages and other people in it. |
| **The captions of the Mac app use the helper for spoken messages, in pieces** | It takes the stream that a recording has, and keeps the sound on the Mac. The engine of WebKit takes no stream and may send the sound to Apple. The price is that the words come after each pause. A helper that hears live would need a second capture or the sound of the window as a stream. |
| **On with the next microphone, but only when the one before is gone** | A headset that is only plugged in would change the sound in the middle for nothing: the microphone that the recording has still hears the user. |
| **Mixed in solumd, into the one file** | The recording, its transcript and its summary stay what they are. Who spoke cannot be told from it. |

## Permissions on the Mac (2027-01-01, issue 934)

The last page of Setup and Settings → Privacy & Security use the same native permission checks and controls. This supersedes the first-use-only permission decision in #322 and #425. The user can finish without any grants and return at any time. Only an explicit choice may start a permission request or a sequence of selected requests. An OS permission grants no consent to start recording or share data. See [first-run setup](first-run-setup.md#device-permissions-934).

## Architecture Decision Records (ADRs)

- **ADR-001: Node 24 `node:sqlite` for local One-DB** — Chosen over `better-sqlite3` to eliminate C++ toolchain / `node-gyp` build failures for strangers cloning the repo on macOS, Linux, or Windows while keeping real SQLite WAL durability.
- **ADR-002: Dual-mode Tauri v2 + Browser Dev Shell** — `apps/desktop/src-tauri` provides the lightweight native Tauri v2 desktop wrapper, while `pnpm dev` runs the exact same React UI against `solumd` in any browser so contributors without Rust/WebKitGTK can develop and test immediately.
- **ADR-003: Single-Owner Scheduler Lock** — Every scheduled job declares exactly one `owner` (`solum_daemon`, `external_mcp`, or `disabled`), preventing multi-scheduler overlap.
- **ADR-004: Server-Enforced Provenance on MCP & Localhost CSRF Protection** — Incorporated from Gemini (`agy`) security critique: `solumd` ignores caller-asserted provenance on `/mcp` (always tagging external MCP calls as `agent_service`) and rejects non-local `Origin`/`Host` headers with HTTP 403.
- **ADR-005: Encrypted backups are age files, one for each file**: The age v1 format is written with Node's own crypto, so a backup opens with `age` or `rage` and needs no dependency. A key pair locks the files and the passphrase locks the key, so the schedule needs no secret. One file for each file, with numbers for names and an encrypted manifest: a bad spot costs one file and not the rest, checking and removing old ones work without the passphrase, files over 4 GB arise only where the workspace has them, and no archive of somebody else has to be parsed. The price is that the number of files and their sizes can be seen.
- **ADR-006: Sync between own devices is a folder of encrypted files, without a server**: Each device writes only its own numbered files, so any service that copies files will do. Version vectors decide what is newer, not clocks. Two changes that have not seen each other are both kept, and the user chooses. Whole records and chats are sent, not steps, which keeps deletion for good possible. See [sync.md](sync.md).

## Multi-Model Build Attribution

| Model / Lane | Contribution | Verification |
|---|---|---|
| **Claude (`claude-opus-5-6`)** | `@solum/core` security (`provenanceGate.ts`, `ingestFilter.ts`), `OneDb` (`oneDb.ts`), `Reprise` migration & capture controller (`repriseMigration.ts`, `repriseCapture.ts`), full `@solum/daemon` REST + MCP JSON-RPC 2.0 server (`app.ts`, `mcp.ts`, `mcpStdio.ts`, `validate.ts`), and unit tests (`provenanceGate.test.ts`, `oneDb.test.ts`, `repriseMigration.test.ts`, `memoryHub.test.ts`, `scheduler.test.ts`, `server.test.ts`). | 104 core tests + 19 daemon tests passing; clean `tsc`. |
| **Codex (`gpt-6.3-astra`)** | `@solum/core` pluggable memory (`memoryForest.ts`, `llmWiki.ts`, `memoryHub.ts`), unified scheduler with Nightly & Evals (`scheduler.ts`), `modelRouter.ts`, `channels.ts`, `agentServices.ts`, and the complete `@solum/desktop` React 19 + Tailwind CSS v4 UI (all 6 workspace views + Onboarding modal + drag-and-drop + Live Dashboards). | Clean `tsc` + Vite production build (1,640 modules); visually verified via Playwright screenshots. |
| **Grok (`grok-4.7`)** | Lightweight **Tauri v2** Rust desktop shell (`apps/desktop/src-tauri/Cargo.toml`, `build.rs`, `tauri.conf.json`, `capabilities/default.json`, `src/lib.rs`, `src/main.rs`). *(Timed out on Wave 2 core test lane; Claude completed those tests.)* | Validated Cargo/JSON/Rust structure. |
| **Gemini (`agy`)** | Independent security, UX, migration, and onboarding critique (Wave 1). Surfaced caller-asserted MCP provenance forgery & localhost CSRF risks, both addressed in `@solum/daemon`. | Incorporated into ADR-004 and `packages/daemon/src/mcp.ts` / `app.ts`. |
| **Orchestrator (Aria / Grok Bot)** | Private repo creation (`hyungchulc/solum`), v2 docs & shared type contracts, cross-lane integration, end-to-end Playwright verification & screenshot capture, README, cleanup, and git releases. | Full monorepo `pnpm typecheck`, `pnpm build`, `pnpm test` passing (124/124 tests). |

## CLI-First Model Execution (No Custom OAuth / No Token Harvesting)

- **Decision (2026-12-28):** Every model provider runs exclusively through its official installed CLI (`claude`, `codex`, `grok`, `gemini`/`agy`, `cursor-agent`, `ollama`, etc.) using that CLI's own existing login.
- **The model of macOS is the exception (#515).** Apple Intelligence has no command of its own, so the Mac app brings a small program that asks it. That program is a mode of the speech helper, so there is one native program to build, sign and check. It names what it cannot do in the words of macOS, and Solum shows them instead of a guess. A session of Apple is made anew for each request, because the conversation is in Solum: when its window is full, only less of the older turns goes along. The window is what macOS says, or 4,096 tokens where it says nothing. Setup suggests it when macOS reports it ready and the workspace has no chosen model (#988).
- **MCP servers are not model providers:** a server that the user adds can ask for an OAuth sign-in, and Solum does that itself (#164). See [Security](security.md).
- **Hard boundary:** Solum must never implement custom OAuth flows for model providers, never read/harvest/reuse CLI credential files or tokens, and never call provider HTTP APIs directly with harvested credentials.
- **Single exception (GPT / OpenAI only):** In Settings > Models, GPT/OpenAI alone offers a product option between **Codex CLI (default)** and **ChatGPT-account OAuth sign-in**. This is a product option, not an established provider capability: tie it to an officially supported integration for Solum and fail closed when unavailable; never reuse another client's OAuth client or CLI credentials; Codex CLI stays the working default. No other provider exposes an OAuth option. Until such an integration exists, Settings does not show the choice, because it could only be looked at (#6).
- **API keys of the user's own (owner, 2026-12-30, #516):** The CLIs stay the default. Beside them, Solum may call the official HTTP API of OpenAI, Anthropic, xAI and Gemini with a key that the user has typed in for that. This does not loosen the boundary above: no key or token of a CLI is read or used, and a sign-in of a program that is pasted as a key is refused.
- **Taken while building #516, not yet confirmed by the owner:** The yes to the bill is bound to the exact words and to the key. Solum chooses nothing of the API by itself until the user puts it in the order. The user chooses which models of a company show up in Solum, because OpenAI alone lists dozens. Solum has no price list, so the monthly budget in dollars counts only what a company reports (xAI does), and the limits in tokens are there for the others. A request that breaks off after it went out is not given to another model.
- **Taken while building #132 (2026-12-29), not yet confirmed by the owner:** A program is asked only when its documentation or source shows that text in a request cannot make it use a tool or read a file. Until then Solum shows it as found, with the reason. A new program was never added to the default list of Auto; since 2027-01-02 every connected one counts (see above). Names of programs that Solum could never ask were on that list from the start. They are taken off once, also in a restored backup, so that a later version starts none of them by itself. Of the programs in #132, OpenCode passes, where no administrator has set something that ranks above Solum's configuration; Grok and Gemini (`agy`) were added later through their own issue (#338) with their own switches, and Cursor does not pass yet. See [research/cli-programs.md](research/cli-programs.md).
- **Detection contract:** Provider availability is determined strictly by checking whether the CLI binary exists on `PATH` and querying its own login/status command.
- **Several accounts of AI programs (owner, 2026-12-30, #629; "Not only Codex or Claude Code"):** An account is chosen once for each program, not for a chat, and the one conversation of Home goes on across accounts.
- **Taken while building #629, not yet confirmed by the owner:** Added accounts are logins of this computer in `~/.solum-ai-accounts`, not of a workspace, because a workspace can be moved, synced and backed up. "claude" in a setting means the chosen account; in usage and limits it is the login of this computer, so older numbers keep their meaning. Only accounts whose program proves that it uses the given folder are used. What a program may do beyond Manual (Bypass, Auto) is not carried over to an added account. A program gets accounts only where a login by folder is documented; the others say why they have one. Grok accounts can be signed in to, but not chosen, until Solum sends Grok messages. An API key that was added is not chosen like an account: each key has models of its own, so picking the model picks the key.

## An answer while it is written (2026-12-30, issue 718)

- **What counts is still the end.** Every program is read as before, and its answer, usage and limits come from the same output (`parse` in `providers.ts`). Claude is asked for its pieces with `--include-partial-messages`, and those lines are taken out again before the output is read. So the stored turn is the same, byte for byte, and only a turn on Home asks for pieces at all.
- **Which program shows what.** Text piece by piece: Claude, Ollama (`stream: true`), Antigravity (`text_delta` of a step), OpenCode (as often as it reports a part) and the four APIs. `codex exec --json` reports whole items: its steps show as they come, and its text when it is there. No program is made to look as if it streamed. Grok is not asked today.
- **Only the request that writes the answer is shown.** On Home the first request can also ask for a tool, so its text shows only when it has the form of an answer. Summaries, searches and the choice of a tool never show as text.
- **`doing` comes from an event only:** the program says that it thinks, searches or uses a tool, a server of the user got a call, or Solum has found sources and handed them over. Without an event there is nothing to say.
- **A text goes away with an answer that Solum does not take**: a forbidden tool, a limit, an error of the service, settings that changed meanwhile. What was written down of it is overwritten too. It stays, marked, when the user stopped it, when the time was up, or when the connection broke off.
- **Private mode** puts the real values back into the pieces as well. The end of a text that could be the beginning of a placeholder is held back until the rest is there.
- **On the disk** is only what a crash would cost, every three seconds at most. In an incognito session nothing, because the turn was stopped and nothing is written while it is on.
- **A window asks with one request that waits** instead of asking all the time, and gets the whole text each time, so a lost answer costs nothing. solumd puts the text together only when somebody looks.
- **Half an answer is no answer elsewhere:** a turn that is not complete does not go to the forest, an export says so below it, and a model that gets it as an earlier message is told that it was stopped.

## The next message during an answer (2026-12-30, issue 717)

- **Pressing Send is the yes.** What is sent during an answer becomes a row of its own in `home_next`, with its own model, thinking, files, web, tools and "only on this computer", and the draft is emptied in the same step. It goes out by itself when its turn comes, in the order in which it was sent. Until then it can be changed or taken back.
- **One turn for each message.** The row goes and its turn begins in one transaction, under the same id. So neither a second window nor a crash can send it twice, and once it has gone out it is never sent again by itself.
- **Whether it is an addition is up to the model**, never to a list of words. For each message that is sent during an answer, the model that the message is for gets one short request: this message, the ones that it could belong to, and nothing else (`addsToWhich` in `homeNext.ts`). It is in the log of what was sent as "Whether a message adds to an earlier one". No clear yes, no answer in time or no such request at all means that it is a message of its own.
- **An addition stops the running request, and the same turn asks again with both.** No program that Solum starts can be told more in the middle of a text: Claude takes a message in only after a tool, Antigravity asks to wait, and for the others nothing is documented (`docs/research/cli-programs.md`). So there is one rule for all of them, and one answer for both. It costs what the stopped request had used. What was read or searched for the first message is read again. When the message to which it adds waits too, both go out together.
- **Except when something can have changed outside.** From the first call of a tool of a server, or the start of a program that may do more than Manual, the turn is not asked again. The addition is then answered next, and that request has the first message and its answer.
- **Only messages with exactly the same choices are ever in one request**, also in the short one that asks about them. So what stays on this computer is never put together with what goes to a service, in neither direction.
- **Everything is asked again right before it goes out:** the settings for privacy are the same as when it was sent, without a change and back or a restore in between; the same model with the same account would get it; the model and the files are there; it is not incognito. The checks of every request follow. If something does not hold, it is held with the reason.
- **Held means that only the user lets it go.** Also what comes after a message that got no answer is held, because it was most likely written with that answer in mind, and the failure would otherwise be gone from view. When the user stops an answer, the next message goes on, and the stopped one keeps its place in the conversation with what there was of it. After a restart of Solum everything is held: time has passed, and what became of the message before it is not certain. Only what waits for a connection goes on waiting (see below).
- **A message that went out by itself and failed waits again** with the reason, because nobody was there to be told, and it says when it may have arrived.
- **At most 20 wait.** With one Ollama that answers one request at a time, the short question comes after the running answer, so there an addition is answered next.

## Several answers side by side (2027-01-02, issue 906)

This changes one rule of the section above: a message that is sent during an answer does not wait for its end any more. What is said there about messages that wait holds for those that still do.

- **The newest question is in front.** It stands at the end of the conversation with its answer, and everything that began before it goes on in a line of its own above the field (`active` and `beside` in the state of the conversation). Chat apps give each long job a chat of its own. Solum has one conversation for everything, so what is long moves aside there.
- **Nothing decides in advance whether something is long.** Everything is answered at once, as long as there is room: as many answers at a time as programs run at a time for jobs (`programsAtOnce`, 4, or 2 below 12 GB of memory), and one at a time by a model on this computer. What has no room waits and says for what.
- **An answer comes when it is done, as a turn of its own with its question.** It is put above an answer that is being written, never into it, and what the user reads stays where it is.
- **The model of the new message knows what runs** and says in its first step whether the message adds to one of these, wants one of these stopped, or is something new (`RUNNING_RULES` in `homeWorks.ts`). That is no request of its own, and no list of words. It gets the running ones with a number, and what it says counts only for a number that it was given. With tools of a server the first step is not one of Solum's, so there `addsToWhich` asks before it. Other choices, such as another model, never go into a running request. Such a message goes out right after the one that it belongs to.
- **A stopped one goes into the conversation at once, and one that failed stays in its line.** The reason would otherwise be gone from view while something else is read. It goes into the conversation when something else is asked or when the user puts it away, and it is never written back into the field by itself, because there can be other words in it.
- **A failure holds only what belongs to it.** The others go on, because they were not written with that answer in mind.
- **Each turn has a row of its own**, the newest in `home_conversation` and the others in `home_aside`, with the same columns. The transaction that puts an answer into the conversation writes its number into that row (`active_answer`). So after a crash each is settled by itself, and none is asked again. An older Solum does not know the other rows and leaves them alone.
- **An answer is refused only when what it had read was changed or taken away meanwhile**, not when another turn has added something to the conversation.

## Keeping a Mac awake for a Task (2026-12-31, issue 748)

- **Off at first**, `general.awakeForTasks`, and off stays off after a restore from a backup that had it on.
- **macOS does it:** `/usr/bin/caffeinate -i -w <solumd>`, without a shell and with an empty environment. `-i` holds back only the sleep for want of somebody at the keys. `-s` sounds right because it counts only on power, but as Apple describes it, it holds back every sleep of the system, that of a closed lid too. So Solum asks `/usr/bin/pmset -g batt` before the start and every 10 seconds after it, and everything but a clear "AC Power" ends it.
- **Only while a worker of a Task runs, or the answer is written from what they brought.** `-w` ends it with solumd, also after a crash, a forced quit and a switch of the workspace, which is another solumd.
- **Not on Linux and Windows.** The idle lock of systemd is not followed by every desktop, and Windows wants a call from a program that stays. So the setting is not shown there.

## Asking from a paired phone (2026-12-31, issue 769)

- **A right of its own.** Decided by the owner, because a chat can start work and costs money. The apps that were looked at do it like that too.
- **It is the Home chat and its queue.** A question from a phone is a row in `home_next` like one that was sent during an answer, so there is one order, one set of checks and one way in which nothing is sent twice. The draft on the computer is not touched by it. `device_questions` says only which rows and turns came from which device.
- **The answer belongs to the chat and not to the phone.** After the end of a device, what is being written is finished, and what has not gone out is held.
- **A yes from a phone is for once, and to exactly what was shown.** Everything that would last stays on the computer. So does what was allowed for messages that are sent in the app, such as a program that may do more than Manual.
- **The phone asks with a request that waits,** as a window does, and not over a connection that stays open.

## What "always" means for a tool that acts (2026-12-31, issue 844)

- **Always means every later message.** A yes that ends with the message it was given in is none, and being asked again and again teaches people
  to press without reading. So the yes covers the tool with any input, or with any text to the recipients that the user chose.
- **The review of #295 still holds:** "do not send" wins over an old yes, a wish of a page is asked about, and a yes for Mia is none for Ben. The
  last one is compared by Solum. The first two are about meaning, so a model looks at them, in a request that has no answer of a tool in it.
- **The same model as the chat.** It has the message and the call already, so nothing reaches anybody new, and every limit and privacy setting of
  the chat counts for this request too. When it may not or cannot answer, the user is asked.
- **Every covered call of a tool that acts is looked at, also the first one of an answer.** Nothing in the structure of a turn tells "send it"
  from "do not send it". A tool that only reads is never looked at. It changes nothing, and whether it asks goes by which server has said
  something before, as until now.
- **Taken while building, not yet confirmed by the owner:** a call that was made already in the same answer is asked about, and after a no the same tool
  is asked about until the answer is written. A question despite a yes for good offers only a single yes.
- **What is allowed for good is neither synced nor restored**, as before. An export has the tool and whether it is free, and not for whom.

## Without a connection

- **What counts as offline.** Only that the service of a model was not reached, by what its command says at that moment (`saysNotReached` in `providers.ts`), or by the failed connection to an Ollama on another computer. A missing sign-in, a limit, an answer with an error status, a connection that broke off later and a timeout are ordinary failures. In doubt it is one of those. Solum asks no host just to find out. What the window or the system says about the network is a hint to try sooner, or, without any network address, not to try.
- **The choice** is `models.whenOffline`: `tell` (default), `wait` or `local`. It is about chat messages in the app. The shared conversation on Home, with Timeline and Quick Ask, goes by all three, and incognito by `local`, because nothing of it is kept. A turn of Home is never handed to another service after a refusal of one that was picked by name. With `tell`, and when a message may not wait, it is handed back to the field. Other features, such as summaries and captions, and answers in messengers only say what is wrong. With **Quota**, the other connected programs come first, so a local model in the order answers as before.
- **`local`** asks a model that Ollama runs on this computer, first the ones that the user has named in the settings. Never one of a cloud or on another computer, and not Solum Local, which only quotes notes. It also answers when nobody knows whether the message arrived, because it sends nothing on. The answer says why, and that it had no web and no tools when the message asked for them. On Home it gets the conversation as the service would have got it: nothing that was said only for this computer goes along, because the turn itself is not kept back from the next model. The chat stays with the model that the user picked.
- **`wait` on Home** uses the queue of the messages that were sent during an answer (`home_next`), with the state `offline`. So there is one order for all that waits. One that did not reach its service goes back in front of what was sent meanwhile, under its own id. What is for a service stays behind it, whichever service that is, and is not asked about as a possible addition. What needs no connection (only on this computer, Solum Local, a model that Ollama runs here) goes past it. One that may not wait, because of tools or excluded words, is refused behind it and stays in the field.
- **The tries, the yes and the checks are those of `ChatQueue`** (`due`, `missed`, `ended`, `requireReach` and `requireAllowed`), so both queues keep the same rules. Every 5 seconds Solum looks at its own clock and the addresses of this computer, and asks nobody. The try is the message itself. A press on **Try now**, a new message behind it, a network that was not there before, and the window that says it is online make it due at once.
- **It goes on waiting after a restart, and after incognito**, because waiting is what the user chose, and nobody has got it. Its turn begins in the same transaction in which its row goes, so a crash during a try leaves an unfinished turn that is not sent again, and what was behind it is held. A change of the setting, there and back too, or of what is private holds all of it. **Send again** is then a new yes with the settings as they are.
- **A request that was stopped once for an addition is no proof any more**, whatever the second one says.
- **`wait` in the older `POST /api/chat`** keeps the message in `chat_queue` in One DB. `ChatQueue` sends it with the message itself as the try: after 15 seconds, then less and less often, at most every 15 minutes. Each try is in the usage and in the log of what was sent. A claim in the database makes sure that it goes out once. One that was on its way when Solum stopped may have arrived, so it is held and not sent again.
- **Only what is proven not to have arrived waits, or goes out again by itself** (`nobodyGot`). Words that sound like a missing connection are no proof, and then the message is reported as failed or held, with "It may have arrived". Proof is that a request never went out, that the program never started, that an Ollama on another computer refused the connection or its name was not found, or that Claude says exactly this of a single try. For that, Claude tries only once while the setting is `wait` (`once` in `providers.ts`), because it names only its last failure. Any tokens, cost, API time or other output speaks against it, except two things that Claude Code writes by itself: the line with which each run starts, and the same error once more as a message. A line about a second try, any piece of an answer, a line that cannot be read, and a run that took longer than it takes to give up a silent connection are no proof (see [research/cli-programs.md](research/cli-programs.md)). Codex leaves no such proof: it tries again by itself, begins its turn before it connects, and says the same of a connection that broke off. Neither does a search of the web, nor an Ollama that has answered. So these messages do not wait. With Quota, everybody who was asked must provably not have it.
- **What is asked again right before it goes out:** that the setting still stands as it was given, without a change or a restore in between; that the chat is still there and not kept on this computer; that the same model would get it; that it goes no further than when it was written: with Quota to no other models, in no other order, and not on after a used-up limit if it did not then, never to another place, and with no larger budget or limit (`Reach`, kept with the message and compared again with the one model that is about to be asked); the budget and the limit of that model, which hold here also for a model picked by hand, because nobody is there to see the cost; and that nothing in it has words that the user excludes. Else it is held with the reason, and so is what comes after it in the chat. Only the user takes up a held one, by putting it back into the field and sending it.
- **A resent message gets no more than Manual** from the program of its model, whatever is chosen in Security, because nobody may be there to see what it does.
- **Messages with tools do not wait**, because the user decides about each call while it is made.
- **Messengers** that cannot be reached are asked less and less often too, at most once a minute apart. Captions and the meeting assistant stop by themselves after a failure. Once a day, Solum asks the companies of the user's own API keys which models they have, unless “Tell me about new models” is off, Solum is in Incognito or only this computer may be used. Solum has no other checks that go out by themselves: MCP servers are asked only when they are used, and there is no update check or lookup of limits yet.

## No bottlenecks in work that Solum does by itself (2026-12-29 12:35 KST, issue 219)

The owner: "그 solum에서도 병목은 최소화해야함" (Solum itself must also keep bottlenecks to a minimum). Taken while building it, not yet confirmed by the owner:

- **The order of the nightly list counts only between steps that touch the same thing.** Everything else runs side by side. Which steps stay one after another, and why, is in [blueprint.md](blueprint.md), 3.5.2.
- **Jobs and Tasks run beside each other too** (31 December 2026). What two of them must never do is write the same, and the same list says that for steps and for jobs. The limits are fixed and not in the settings. Which steps and jobs those are, and how it is known, is in the same chapter.
- **A Task is refused only while the same one is at work.** Before, each start was refused while any other Task ran, and the user had to come back. Now it begins, and its workers wait for a place and say so.
- **A failure ends only what waits for that step.** "The run ends there" was the default of all steps from the start, so one full disk or one missing folder kept the whole night from its work. The switch at each step now says whether what waits for it still runs. Nothing that was held back for safety goes on by this: what deletes after a failed backup still does not.
- **What deletes after a backup in the nightly list goes by that backup alone.** It waits until the night has made its own, also when the Backup job is at work at that moment: the night waits for that job and then makes one itself, whatever became of the other. A backup that failed, was stopped, or was left out because the disk is almost full holds it, unless the switch at the step says that the others go on. The price is a second backup in such a night, and a disk that stays full until the user makes room when their list has the backup first. The Backup job with a time of its own promises less: a cleanup never runs beside it, but its failure holds no night that has no backup in its list.
- **Never two passes in one forest at a time**, and never two that write one page. That is no waste to be saved.
- **A picked model stays picked.** Another one is asked only where Solum chooses, as for a part of a Task that the user has left to it, and only when it is certain that the first one failed. A yes to one exact model (a pass, a program that the user named for a part of a Task) is no yes to another. A task in the inbox goes to the agent that it was given to and to no other one.
- **An agent elsewhere holds up nobody.** Each task in the inbox has a claim of its own, so one that is slow or silent keeps only its own task. Solum never gives that out again by itself, because it could be done twice.
- **No new place to look.** Why something waits stands where the work is shown already: live activity, its details, and the steps in the Scheduler. What waits for a yes stands together at the top of the bell.

## Updates of the app (2026-12-31, issue 134)

Taken while building it, not yet confirmed by the owner. The address, the key and the first signed release are his ([updates.md](updates.md)).

- **An own small feed and no updater of somebody else.** The rules for the signed feed were there. Sparkle or the updater of Tauri would add a dependency with a feed and a key of its own beside it.
- **Two signatures.** The key of the owner says which file is the update, and the signature of Apple that it is from the same team as the running app. A place for files that was taken over can pass neither.
- **The old and the new app change places in one step,** and the old one stays beside it. A copy would leave a moment with half an app, and going back would need a download.
- **By itself only while nobody is at the window.** To install at the next quit would be simpler, but an app in the menu bar is hardly ever quit.
- **No way back for the data.** The app goes back, the workspace does not. Where the old version cannot read it any more, Solum says so and names the backup, instead of restoring one over what was written since.

## Search by meaning with OpenAI's embeddings, for those who want it (2026-12-31, issue 951)

Taken while building it, not yet confirmed by the owner. The local way (a model in Ollama) stays the default; OpenAI is a choice of its own, off until chosen and agreed to.

- **One choice under Settings → Memory → Search by meaning**: Off, a model in Ollama on this computer, or OpenAI with the stored OpenAI API key. `memory.openaiEmbedding` holds the OpenAI model (empty = off), `memory.openaiEmbeddingSources` the places that belong to it (pages and records from the start, captures only once chosen), and `memory.openaiEmbeddingAgreed` the exact consent token (wording version, model, places). Nothing is sent before that token matches exactly what is shown (`meaningAgreed`); a change of model or places is no agreement, and the estimate is shown again.
- **What goes out and what it costs are shown from the real text** (`MeaningIndex.estimate`): pages of the active built-in memory (a plugin memory is not read here), records, and captures (records of the screen). Tokens are estimated by script (`estimateTokens`); the price list and the day it was read (`text-embedding-3-small` $0.02 and `text-embedding-3-large` $0.13 per million tokens, read 2026-12-30) are kept beside it, and the test checks the estimate against the tokens the service counted afterwards. Each request is written into `sent_requests` (`meaning_index` for the index, `meaning_query` for a search) and `model_usage` with its cost, so it counts against the monthly budget and is listed under what leaves the computer.
- **Never goes out**: lines that stay on this computer (an excluded word in the notification keyword list, with the line after it, as `withheld.ts` holds them), captures of an app that is excluded now, anything while Solum is incognito, nothing at all while private mode is set to keep everything here (private mode alone takes personal data out of each text first), and nothing when the monthly budget is used up. A mark that comes later is honored on the next pass: the kept-back line drops out of the text, the old vectors of it are deleted, and a search that has an excluded word is not sent. In memory search and in the local search (`createLocalSearch`, `/api/search`) a record or capture found only by meaning is added beside the word hits, and the Search view says that the search text goes to OpenAI while this is on.
- **Vectors carry their model and size**, and two models or two sizes are never compared. Changing the model builds the new index beside the old one; the old one answers searches until a pass completes the new one, and only then are the old vectors dropped. Switching the search by meaning off deletes all of its vectors (`deleteAll`, also on reset and restore of settings).
- **Each text is paid for once**: vectors are stored per exact passage text (`text_hash`) right after each answer, a stop lets the request that is out finish, and a restart continues with what is missing. A query embedding is stored by its text like a passage, so the same question twice costs once.
- **When it cannot answer** — no network, a key that is refused or removed, a budget that is used up, incognito, private mode that keeps it here, an index still being prepared — searches answer by words and the status carries the reason in one line, in the app's ten languages where it is shown in the settings.
- **A restore is no new yes**: `openaiEmbedding`, the places and the agreement stay the ones of this workspace (`"now"` in `restoredSettings.ts`), and the vectors are not brought back (`meaning_embeddings`, `meaning_items`, `meaning_builds` are `"now"`): they are made again by the engine after the user agrees here.
- **What was not measured here**: the pull request reports the hit@1 of the search on a synthetic set of questions with known answers in English, Korean and Japanese, with a stand-in for the service (`meaningQuality.test.ts`). Real OpenAI vectors were not asked for in this workspace: no key was used and nothing was spent. The owner checks the quality against real questions on the real Mac.

## Small human moments (2027-01-01, issue 952)

- **One sentence, the same for every model, language and day.** `PERSONAL_TOUCHES_RULE` in `personalTouches.ts` says that when a person at the next desk would add a short line of their own, the model may end its answer with one: at most one, only at the end, never instead of the answer, never in the same words twice, in the language and tone of the conversation, and only when it is true and gentle. It is put into the instructions of the main conversation when `general.personalTouches` is on.
- **No list of occasions, no fixed text, no date or word compared to write a line.** The code does not choose a moment or wording. It gives the facts of the moment with the turn and the model decides: the day, clock and zone where the user is (`questionFacts`), when the user last wrote in this conversation and how long ago, and the projects and tasks that became done since then, with when they were created and finished (`momentFacts` in `homeSources.ts`).
- **Settings → General → Personal touches**, on from the start. It stays off after a restore from a backup that had it off. When the person says to leave it out in the chat, the isolated decision of `consider_change` (`CHANGE_RULES` in `homeChanges.ts`) returns `{"tool":"personal_touches_off"}`, Solum writes `general.personalTouches: false` and answers `Personal touches are off…`, the same way a task or an event is changed by name.
- **Where it is, and where it never is.** The main conversation (`DIRECT_RULES` in `homeReadTools.ts`, and `answerChat` for the turns whose answer is written through it), and the last step of a Task (`SYSTEM` in `taskAnswer.ts`, whose `onUserComputer` is a marked place filled in when the answer is written). Never for a message to somebody else (`usedFor: "channel"`, `situation`), a saved case (`answer_eval`), a quick question (`quick_lookup`), a question from the Quick Ask window (the `quick` flag that window sends through `home_next`), Quick write, or a prompt of its own (jobs, the morning brief).
- **`never the same twice`** is in the sentence itself: the earlier replies of the conversation go with the turn, so the model sees what it said before.

## Work that is given in the chat (2027-01-02)

Decided by the owner after using the packaged app.

- **An order is enough.** The message, or the press on **Do this**, is the permission, and the work begins with it. A page with the texts of each
  request to read and to tick helped nobody: whoever gives an order has said what they want, and a worker can only read the web and write text. What
  went to whom stays readable behind **Details** and in **What leaves your computer**. Only what a job puts down waits for **Start**, because
  nobody sits in front of it, and what could not start because of a setting or a limit.
- **Cancelled is cancelled.** What the user stops needs no review. A worker only returns text, so nothing outside can have happened. What
  a crash or a quit cuts off is "Interrupted" and can be run again.
- **No budget for a Task.** How much a search or an analysis needs shows only while it is done, so a number set before would end good work
  or nothing. What counts is a limit that the user has set and what is left of their plan, and both are looked at before a start.
- **Workers look things up themselves**, with the search of their own program and under the same switch as the chat. Work in the background
  that may not look anything up is of little use, and most of what people hand over is research.
- **Every connected program can work on a Task**, and Solum picks for each part: of all who can do it the one with the most left of its plan, and
  what the user keeps of a plan only after everybody else. Free models and those on this computer are small, so they get light work, and harder
  work only when no plan has anything left. Only a program that the user names is fixed. From any other one the next takes over when it returns
  nothing: Solum has picked it, so a limit or a missing sign-in of it is no news for the user. Models behind an API key are left out, because
  each call costs money of its own, and so is Apple Intelligence, because its window is too small for a part of a Task.
- **The results are always put together**, by another program when the one of the chat cannot, and after the next start when Solum ended
  before. Asking twice after a crash costs a little of the plan. A list of parts that nobody put together is not what was ordered.
- **The result stays in the task, and the task is done then.** One DB is to hold the work that is really needed, and most of it nobody will touch
  by hand, so what comes of an order is in its notes and can be found without the chat. A task that the user had written down before is different:
  a result can be only the first half of it, such as the number for a call. So that one is done only when the worker says that nothing is left.
