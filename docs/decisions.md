# Solum Architecture & Owner Decisions

## Owner Decisions (2026-12-28 21:21 KST)

These authoritative owner decisions supersede Phase 1 design drafts:

| # | Decision | Impact on Solum |
|---|---|---|
| 1 | **Product name is `Solum`** | Repo `hyungchulc/solum`, packages `@solum/*`, app identifier `dev.solum.app`. |
| 2 | **Public open-source product from day one** (public open-source and license parts superseded 2026-12-29, see below) | No Mac-only build assumption, no hardcoded personal paths, MIT license, English README for outside users. |
| 3 | **Reprise absorbed into Solum** | No separate Reprise installation required. Solum provides direct migration from existing Reprise DBs/exports and a built-in capture module interface; search lives exclusively in Solum. |
| 4 | **Pluggable memory with Memory Forest + LLM Wiki** | Default is automatic Memory Forest; Karpathy-style LLM Wiki is a built-in first-class adapter; clean `MemoryAdapter` interface allows plugging in additional systems. Supports connect existing, start new, and cross-adapter migration. |
| 5 | **Nightly maintenance & evals built into Scheduler** | Unified scheduler includes first-class `nightly_maintenance`, `retrieval_eval`, and `answer_eval` job types with single-owner enforcement. |
| 6 | **Public API channel adapters** | Telegram, Slack, WhatsApp, and iMessage connect through clean public-API adapter interfaces. |
| 7 | **First-class drag-and-drop** | Drag-and-drop of files, images, and folders works directly in Chat and One-DB views, storing attachments locally and indexing metadata. |
| 8 | **Grok Bot & multi-agent-service ecosystem** | Solum exposes a standard MCP server so Grok Bot connects cleanly out of the box, with optional Tailscale SSH VM bridge for power users. External agent services (Meta Muse, Pickle, generic MCP/HTTP/CLI agents) plug in through `AgentServiceAdapter`. |
| 9 | **Notion-like One DB + Live Dashboards + Clean UI** | Table, Calendar, Board, and agent-drawn live Dashboard views over one local SQLite DB, styled with Claude/ChatGPT/ORBIT minimalism. |
| 10 | **Provenance Execution Gate** | Only `user_direct` or explicitly `approved_plan` can trigger outbound/mutating actions. Untrusted data (`web`, `mail`, `message`, `notification`, `ocr`, `file`, `tool_output`, `agent_service`) is blocked by code and covered by automated tests. |
| 11 | **Pre-ingest Exclude App & Exclude Notifications** | Exclusion filters execute before storage or memory ingest. |

## Later Owner Decision (2026-12-29 10:01 KST; license terms tightened 2026-12-29 21:55–22:07 KST)

| Decision | Impact on Solum |
|---|---|
| **Not open source; source stays private until fresh approval** | Supersedes the public open-source and license parts of decision 2; no Mac-only build assumption, no hardcoded personal paths and an English README still hold. As confirmed at 22:07 KST, the GitHub repository remains private with no publication or visibility change until fresh owner approval. |
| **Tightened proprietary license and private-compatible CI** | `LICENSE` covers both authorized Source and Builds: individuals may self-build from authorized source free for personal, non-commercial use; official packaged/signed/auto-updating installers may be offered separately (free or paid, no price committed in the license); companies and organizations require a separate prior written license from `@hyungchulc` regardless of build method; unauthorized resale, rebranding, repackaging, redistribution (including unchanged copies, modified copies/builds, or paid/free bundles), and hosted service operation are explicitly prohibited; GitHub Terms of Service platform rights (if and when public) and third-party notices remain respected. CI remains private-compatible on existing self-hosted runners with hardened checkouts until fresh approval or hosted-minute availability. |

## How Models Are Chosen (2026-12-29 10:46 and 11:07 KST, issue 6)

| Decision | Impact on Solum |
|---|---|
| **Auto and Quota are two modes** | Auto picks how strong a model answers and how long it thinks, by how hard a message is. Quota picks whose subscription answers, by the room left until its reset, and never a weaker model because a message looks easy. Both can be on. Manual asks what the user has set. |
| **The level of thinking is apart from the model** | A choice of its own in the chat, for each role and in general, with the levels that a program has. One that lacks a level uses the next lower one, or its lowest, and says so. |
| **One main model, others as subs, and presets** | Roles for the chat, coding, analysis, quick lookup, summarizing, writing and what stays here. A preset only fills in the settings that are shown, after a preview, and any later change makes it "Custom". |
| **Use up what is included, and no more** | A reserve (10% unless changed) is kept until a day before a reset. A program at its limit is skipped until the reset, and a name that Claude can bill beyond the plan is refused. Whether a program may go on as paid extra use is a setting of that account, which Solum never changes. A share that nobody reported is called unknown and never shown as a number. |

What was decided while building it: a workspace that had Auto before keeps it as it was (`autoDifficulty` is off) until its user chooses Auto or a preset again. "Take turns" is a switch of its own. With "Auto-fallback" off, Quota still begins with who has something left, but never goes on to another program after a limit. Solum has one login for each program, so "which login" means which program. A message that stays on this computer — by the switch, or because Auto or Quota picked a model of this computer under the preset "here" — is held back unless the models of Ollama say right before the call that it runs here: what cannot be said to be here now is not sent anywhere.

## Architecture Decision Records (ADRs)

- **ADR-001: Node 24 `node:sqlite` for local One-DB** — Chosen over `better-sqlite3` to eliminate C++ toolchain / `node-gyp` build failures for strangers cloning the repo on macOS, Linux, or Windows while keeping real SQLite WAL durability.
- **ADR-002: Dual-mode Tauri v2 + Browser Dev Shell** — `apps/desktop/src-tauri` provides the lightweight native Tauri v2 desktop wrapper, while `pnpm dev` runs the exact same React UI against `solumd` in any browser so contributors without Rust/WebKitGTK can develop and test immediately.
- **ADR-003: Single-Owner Scheduler Lock** — Every scheduled job declares exactly one `owner` (`solum_daemon`, `external_mcp`, or `disabled`), preventing multi-scheduler overlap.
- **ADR-004: Server-Enforced Provenance on MCP & Localhost CSRF Protection** — Incorporated from Gemini (`agy`) security critique: `solumd` ignores caller-asserted provenance on `/mcp` (always tagging external MCP calls as `agent_service`) and rejects non-local `Origin`/`Host` headers with HTTP 403.
- **ADR-005: Encrypted backups are age files, one for each file**: The age v1 format is written with Node's own crypto, so a backup opens with `age` or `rage` and needs no dependency. A key pair locks the files and the passphrase locks the key, so the schedule needs no secret. One file for each file, with numbers for names and an encrypted manifest: a bad spot costs one file and not the rest, checking and removing old ones work without the passphrase, files over 4 GB arise only where the workspace has them, and no archive of somebody else has to be parsed. The price is that the number of files and their sizes can be seen.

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
- **MCP servers are not model providers:** a server that the user adds can ask for an OAuth sign-in, and Solum does that itself (#164). See [Security](security.md).
- **Hard boundary:** Solum must never implement custom OAuth flows for model providers, never read/harvest/reuse CLI credential files or tokens, and never call provider HTTP APIs directly with harvested credentials.
- **Single exception (GPT / OpenAI only):** In Settings > Models, GPT/OpenAI alone offers a product option between **Codex CLI (default)** and **ChatGPT-account OAuth sign-in**. This is a product option, not an established provider capability: tie it to an officially supported integration for Solum and fail closed when unavailable; never reuse another client's OAuth client or CLI credentials; Codex CLI stays the working default. No other provider exposes an OAuth option.
- **Detection contract:** Provider availability is determined strictly by checking whether the CLI binary exists on `PATH` and querying its own login/status command.

## Without a connection

- **What counts as offline.** Only that the service of a model was not reached, by what its command says at that moment (`saysNotReached` in `providers.ts`), or by the failed connection to an Ollama on another computer. A missing sign-in, a limit, an answer with an error status, a connection that broke off later and a timeout are ordinary failures. In doubt it is one of those. Solum asks no host just to find out. What the window or the system says about the network is a hint to try sooner, or, without any network address, not to try.
- **The choice** is `models.whenOffline`: `tell` (default), `wait` or `local`. It is about chat messages in the app. Other features, such as summaries and captions, and answers in messengers only say what is wrong. With **Auto**, the list of the user comes first, so a local model in it answers as before.
- **`local`** asks a model that Ollama runs on this computer, first the ones that the user has named in the settings. Never one of a cloud or on another computer, and not Solum Local, which only quotes notes. The answer says why, and that it had no web and no tools when the message asked for them. The chat stays with the model that the user picked.
- **`wait`** keeps the message in `chat_queue` in One DB. `ChatQueue` sends it with the message itself as the try: after 15 seconds, then less and less often, at most every 15 minutes. Each try is in the usage and in the log of what was sent. A claim in the database makes sure that it goes out once. One that was on its way when Solum stopped may have arrived, so it is held and not sent again.
- **Only what is proven not to have arrived waits, or goes out again by itself** (`nobodyGot`). Words that sound like a missing connection are no proof, and then the message is reported as failed or held, with "It may have arrived". Proof is that a request never went out, that the program never started, that an Ollama on another computer refused the connection or its name was not found, or that Claude says exactly this of a single try. For that, Claude tries only once while the setting is `wait` (`once` in `providers.ts`), because it names only its last failure. Any tokens, cost, API time or other output speaks against it. Codex leaves no such proof: it tries again by itself, begins its turn before it connects, and says the same of a connection that broke off. Neither does a search of the web, nor an Ollama that has answered. So these messages do not wait. With Auto, everybody who was asked must provably not have it.
- **What is asked again right before it goes out:** that the setting still stands as it was given, without a change or a restore in between; that the chat is still there and not kept on this computer; that the same model would get it; that it goes no further than when it was written: with Auto to no other models, in no other order, and not on after a used-up limit if it did not then, never to another place, and with no larger budget or limit (`Reach`, kept with the message and compared again with the one model that is about to be asked); the budget and the limit of that model, which hold here also for a model picked by hand, because nobody is there to see the cost; and that nothing in it has words that the user excludes. Else it is held with the reason, and so is what comes after it in the chat. Only the user takes up a held one, by putting it back into the field and sending it.
- **Messages with tools do not wait**, because the user decides about each call while it is made.
- **Messengers** that cannot be reached are asked less and less often too, at most once a minute apart. Captions and the meeting assistant stop by themselves after a failure. Solum has no other checks that go out by themselves: MCP servers are asked only when they are used, and there is no update check or lookup of limits yet.
