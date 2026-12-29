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

## Later Owner Decision (2026-12-29 10:01 KST)

| Decision | Impact on Solum |
|---|---|
| **Not open source for now; source stays private** | Supersedes the public open-source and license parts of decision 2; no Mac-only build assumption, no hardcoded personal paths and an English README still hold. Solum is distributed as a closed app under the proprietary license in `LICENSE`: free for individuals for personal, non-commercial use; use by or on behalf of a company or organization needs a separate license from the owner. The GitHub repository stays private. |

## How Models Are Chosen (2026-12-29 10:46 and 11:07 KST, issue 6)

| Decision | Impact on Solum |
|---|---|
| **Auto and Quota are two modes** | Auto picks how strong a model answers and how long it thinks, by how hard a message is. Quota picks whose subscription answers, by the room left until its reset, and never a weaker model because a message looks easy. Both can be on. Manual asks what the user has set. |
| **The level of thinking is apart from the model** | A choice of its own in the chat, for each role and in general, with the levels that a program has. One that lacks a level uses the next lower one, or its lowest, and says so. |
| **One main model, others as subs, and presets** | Roles for the chat, coding, analysis, quick lookup, summarizing, writing and what stays here. A preset only fills in the settings that are shown, after a preview, and any later change makes it "Custom". |
| **Use up what is included, and no more** | A reserve (10% unless changed) is kept until a day before a reset. A program at its limit is skipped until the reset, and a name that Claude can bill beyond the plan is refused. Whether a program may go on as paid extra use is a setting of that account, which Solum never changes. A share that nobody reported is called unknown and never shown as a number. |

What was decided while building it: a workspace that had Auto before keeps it as it was (`autoDifficulty` is off) until its user chooses Auto or a preset again. "Take turns" is a switch of its own. With "Auto-fallback" off, Quota still begins with who has something left, but never goes on to another program after a limit. Solum has one login for each program, so "which login" means which program.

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
- **Hard boundary:** Solum must never implement custom OAuth flows for model providers, never read/harvest/reuse CLI credential files or tokens, and never call provider HTTP APIs directly with harvested credentials.
- **Single exception (GPT / OpenAI only):** In Settings > Models, GPT/OpenAI alone offers a product option between **Codex CLI (default)** and **ChatGPT-account OAuth sign-in**. This is a product option, not an established provider capability: tie it to an officially supported integration for Solum and fail closed when unavailable; never reuse another client's OAuth client or CLI credentials; Codex CLI stays the working default. No other provider exposes an OAuth option.
- **Detection contract:** Provider availability is determined strictly by checking whether the CLI binary exists on `PATH` and querying its own login/status command.
