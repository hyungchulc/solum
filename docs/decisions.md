# Solum Architecture & Owner Decisions

## Owner Decisions (2026-12-28 21:21 KST)

These authoritative owner decisions supersede Phase 1 design drafts:

| # | Decision | Impact on Solum |
|---|---|---|
| 1 | **Product name is `Solum`** | Repo `hyungchulc/solum`, packages `@solum/*`, app identifier `dev.solum.app`. |
| 2 | **Public open-source product from day one** | No Mac-only build assumption, no hardcoded personal paths (Aria paths only in optional adapter docs), MIT license, English README for outside users. |
| 3 | **Reprise absorbed into Solum** | No separate Reprise installation required. Solum provides direct migration from existing Reprise DBs/exports and a built-in capture module interface; search lives exclusively in Solum. |
| 4 | **Pluggable memory with Memory Forest + LLM Wiki** | Default is automatic Memory Forest; Karpathy-style LLM Wiki is a built-in first-class adapter; clean `MemoryAdapter` interface allows plugging in additional systems. Supports connect existing, start new, and cross-adapter migration. |
| 5 | **Nightly maintenance & evals built into Scheduler** | Unified scheduler includes first-class `nightly_maintenance`, `retrieval_eval`, and `answer_eval` job types with single-owner enforcement. |
| 6 | **Public API channel adapters** | Telegram, Slack, WhatsApp, and iMessage connect through clean public-API adapter interfaces. |
| 7 | **First-class drag-and-drop** | Drag-and-drop of files, images, and folders works directly in Chat and One-DB views, storing attachments locally and indexing metadata. |
| 8 | **Grok Bot & multi-agent-service ecosystem** | Solum exposes a standard MCP server so Grok Bot connects cleanly out of the box, with optional Tailscale SSH VM bridge for power users. External agent services (Meta Muse, Pickle, generic MCP/HTTP/CLI agents) plug in through `AgentServiceAdapter`. |
| 9 | **Notion-like One DB + Live Dashboards + Clean UI** | Table, Calendar, Board, and agent-drawn live Dashboard views over one local SQLite DB, styled with Claude/ChatGPT/ORBIT minimalism. |
| 10 | **Provenance Execution Gate** | Only `user_direct` or explicitly `approved_plan` can trigger outbound/mutating actions. Untrusted data (`web`, `mail`, `message`, `notification`, `ocr`, `file`, `tool_output`) is blocked by code and covered by automated tests. |
| 11 | **Pre-ingest Exclude App & Exclude Notifications** | Exclusion filters execute before storage or memory ingest. |

## Architecture Decision Records (ADRs)

- **ADR-001: Node 24 `node:sqlite` for local One-DB** — Chosen over `better-sqlite3` to eliminate C++ toolchain / `node-gyp` build failures for strangers cloning the repo on macOS, Linux, or Windows while keeping real SQLite WAL durability.
- **ADR-002: Dual-mode Tauri v2 + Browser Dev Shell** — `apps/desktop/src-tauri` provides the lightweight native Tauri v2 desktop wrapper, while `pnpm dev` runs the exact same React UI against `solumd` in any browser so contributors without Rust/WebKitGTK can develop and test immediately.
- **ADR-003: Single-Owner Scheduler Lock** — Every scheduled job declares exactly one `owner` (`solum_daemon`, `external_mcp`, or `disabled`), preventing the multi-scheduler overlap problem observed in Aria's legacy 4-scheduler setup.
- **ADR-004: Provenance-Tagged Default-Deny Gate** — Rather than heuristic prompt-injection regexes alone, Solum enforces structural provenance tagging at the execution boundary so untrusted content cannot authorize side effects even when paraphrased by an LLM.

## Multi-Model Build Attribution

*(Updated as each model lane completes its work in this build.)*

- **Orchestrator (Aria / Grok Bot)**: Architecture integration, repo setup, doc synthesis, cross-model verification, end-to-end testing, UI screenshot verification.
- **Phase 1 Design**: Claude (`claude-opus-5-6`) & Gemini (`agy`) — independent designs + cross-critiques.
- **Phase 2 Implementation Lanes**: *(pending completion — will be recorded with exact model IDs, modules, and review outcomes below)*
