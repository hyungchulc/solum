# Solum Product Design

Date: 2026-12-28 (KST)
Status: Authoritative v2 (incorporates owner decisions from 2026-12-28 21:21 KST)

## 1. Vision

Solum is a local-first **Agent OS** desktop workspace. Instead of scattering AI chat, notes, databases, calendars, memory pipelines, screen captures, and scheduled jobs across separate tools, Solum puts every layer behind one calm, minimal interface inspired by Claude, ChatGPT, and ORBIT.

Solum is designed as a **public product from day one**. It ships with zero hardcoded personal paths or single-user assumptions, runs cross-platform via Tauri v2 (macOS, Linux, Windows) and local web mode, and lets power users connect existing workflows (such as Aria, Reprise, or Grok Bot) through clean adapters.

## 2. Core Design Principles

1. **Zero-Friction Install**: Clone, install, and start chatting in under 3 minutes. No manual JSON editing, no cron wrestling, no exposed directory sprawl.
2. **Calm UI, Progressive Disclosure**: Home is a clean chat surface with an optional side Live Dashboard. Advanced controls (memory layers, scheduler jobs, exclusion rules, MCP endpoints) stay out of the way until opened.
3. **One Database, Multiple Views**: Tasks, events, notes, projects, agent artifacts, captures, and dashboards live in one local SQLite database. Table, Calendar, Board, and Dashboard are views over the same records.
4. **Agent-Drawn Live Dashboards**: Users describe what they want to see ("a widget with the bills of this month that I can check off") and the model writes a declarative [widget description](widgets.md) bound to live One-DB queries, not static throwaway HTML. The app shows it with the real data, and it is saved only after a yes. The older dashboard from the chat (`buildDashboard`) takes no wish: it is always the same overview, narrowed at most by a `#tag`.
5. **Pluggable Memory Behind One Contract**: Every connected model—Claude, GPT/Codex, Gemini, Grok, and local models (Ollama/MLX)—shares one memory contract (`memory_search`, `memory_read`, `memory_timeline`, `memory_propose_write`, `memory_commit_write`, `memory_rollback`). Default is automatic **Memory Forest**; **Karpathy-style LLM Wiki** and custom adapters are first-class options. Users can connect existing memory, migrate between systems, or start fresh.
6. **Reprise Absorbed, Not Side-by-Side**: Screen OCR and meeting audio capture (formerly Reprise) become a built-in, toggleable Solum module. Existing Reprise databases migrate directly into Solum so users search in one place only.
7. **Unified Scheduler with Nightly & Evals**: One scheduler owns recurring jobs, including first-class **Nightly Maintenance** (compaction, deduplication, memory promotion proposals) and **Retrieval / Answer Evals**. Exactly one executor owns each job—no silent duplicate runs.
8. **True Agent OS Connectivity**: Drag-and-drop files, images, and folders directly into chat or records. Connect public messaging channels (Telegram, Slack, WhatsApp, iMessage) through public API adapters. Connect external agent services—Grok Bot (via Solum's MCP server + optional Tailscale SSH VM bridge), Meta Muse, Pickle, and generic MCP/webhook/CLI agents.
9. **Hard Security Invariant (Provenance Execution Gate)**: Only the user's own direct words (or an explicitly user-approved plan bound to a specific target) can trigger outbound or mutating actions. Web pages, emails, incoming messages, notifications, OCR text, dropped files, and tool outputs are tagged as untrusted data and blocked at the execution gate.
10. **Privacy Before Ingest**: Exclude App and Exclude Notifications rules filter sensitive apps and alerts *before* anything enters local storage or memory.

## 3. Feature Map

### Core Workspace (Immediate)
- **Home Chat & Model Picker**: Auto-detects local CLIs (`claude`, `codex`, `grok`, `agy`, `ollama`) and configured endpoints, with offline local mode for instant evaluation. Supports drag-and-drop of files, images, and folders.
- **One Database**: Table, Calendar, Board (Kanban), Gallery, and Dashboard views over unified records.
- **Live Dashboards**: Declarative JSON widget specs (KPI metrics, status breakdowns, timelines, tables) bound to One-DB queries, which the app draws itself. Widgets of the user's own have more kinds of parts, stand on the first screen, and are made and changed through chat or by hand ([format](widgets.md)).
- **Memory Hub**: Memory Forest (default, hidden hierarchical markdown) + LLM Wiki (Karpathy-style interlinked markdown wiki) + custom adapter interface. Connect existing, start new, or migrate. Proposal queue for upper-layer (LTM/XLTM) writes.
- **Unified Scheduler & Evals**: Briefings, Nightly Maintenance, Retrieval Eval, Answer Eval, and custom jobs with single-owner enforcement and run history.

### Optional Modules & Integrations (Toggleable)
- **Reprise Absorption**: Migrate existing Reprise SQLite/JSONL/SQLCipher exports into Solum; built-in capture module interface (staged for OS-native capture daemons) respecting Exclude App rules.
- **Channels**: Telegram Bot API, Slack Web/Socket API, WhatsApp Cloud API, iMessage bridge adapter.
- **Agent Services**: Grok Bot (MCP server + optional Tailscale SSH VM bridge), Meta Muse adapter, Pickle phone/errands agent adapter (provenance-gated), Generic MCP/HTTP/CLI agent service adapter.
- **Privacy & Security**: Exclude App / Exclude Notifications pre-ingest filter + Provenance Execution Gate inspector and audit log.

## 4. Onboarding (Target < 3 Minutes)

1. Choose workspace directory (default `~/.solum`).
2. Choose memory system: **Memory Forest (Recommended)**, **LLM Wiki**, connect existing directory, or migrate.
3. Auto-detect available models (local CLIs, Ollama, or offline demo mode).
4. Configure optional modules (Reprise migration/capture, Channels, Grok Bot MCP) and Exclude App / Exclude Notifications rules.
