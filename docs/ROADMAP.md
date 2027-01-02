# Solum Roadmap

Solum is a local-first Agent OS desktop workspace: one clean native-feeling macOS app where people work with Notion-like databases, dashboards, calendars, drag-and-drop files, shared memory across any AI model, configurable retrieval, an editable system harness, scheduled nightly jobs & evals, and full native Reprise screen/timeline/meeting/caption capabilities — without ever seeing the underlying plumbing.

Every feature below is tracked as a GitHub Issue grouped by milestone and delivered as its own focused Pull Request.

## Standing Architecture Principle: CLI-First Model Execution

- Every model runs through its **official installed CLI** (`claude`, `codex`, `grok`, `gemini`/`agy`, `cursor-agent`, `ollama`, etc.) using that CLI's own existing login.
- Solum **never** runs its own OAuth flows for providers, **never** harvests or reuses CLI tokens, and **never** calls provider APIs directly with harvested credentials.
- **Single exception:** for **GPT / OpenAI only**, Settings > Models offers a product option between **Codex CLI (default)** and **ChatGPT-account OAuth sign-in**. This is a product option, not an established provider capability: it is tied to an officially supported integration for Solum and fails closed when unavailable. Solum never reuses another client's OAuth client or CLI credentials, and Codex CLI remains the working default. No other provider gets an OAuth option.
- **API keys of the user's own** (owner, 2026-12-30, #516): next to the CLIs, which stay the default, the user can add an own key for the official API of OpenAI, Anthropic, xAI or Gemini. It is billed by that company, off until the user has agreed to that, and never a silent way out for a CLI.
- Provider availability is detected strictly from the CLI binary on `PATH` and its own login status command.

---

## Phase 1: Native macOS Design & Experience

**Goal:** Make Solum look, feel, and behave like a refined native macOS application before expanding surface area. The browser development shell and Linux/Windows compatibility stay working while macOS-native parity is staged.

### 1.1 Apple HIG (macOS) Design System & Full Screen Redesign (#4)
- **Spec:** `docs/design-system.md` grounded in Apple Human Interface Guidelines (layout, sidebars, settings, color, typography, materials).
- **Acceptance Criteria:**
  - SF system font stack, semantic macOS type scale, and 8pt spacing grid.
  - Light & Dark mode plus configurable accent color tokens and translucent sidebar vibrancy materials.
  - Native macOS 3-pane layout (sidebar, unified toolbar, content canvas, collapsible inspector) with `lucide-react` SF-Symbols-like icons, smooth subtle motion, and clean empty states.
  - Progressive disclosure hiding raw logs, provenance metadata, and debug details by default.
  - All 6 existing views (Home/Chat, One DB, Memory Hub, Scheduler & Evals, Connections & Reprise, Security Gate) and Onboarding redesigned.
  - Verified with light/dark Playwright screenshots and a real native macOS Tauri v2 window run on macOS.

### 1.2 Full macOS-Style Tabbed Settings Window (#5)
- **Acceptance Criteria:**
  - Native macOS-style tabbed Preferences/Settings window (`Cmd+,`): **General** (including global shortcuts), **Appearance** (theme, accent, density), **Models**, **Memory**, **Connections/Agents**, **Scheduler**, **Privacy & Security** (execution gate, excluded apps/notifications), **Usage**, **Advanced**.
  - All settings persisted in SQLite (`settings` table) via typed REST + MCP endpoints and applied live across daemon and desktop UI.
  - Automated unit and daemon integration tests covering persistence and runtime effect.

### 1.3 Full Internationalization (i18n) & Multi-Language Localization (#31)
- **Acceptance Criteria:**
  - Externalized, typed UI string catalogs with **English (`en`)** and **Korean (`ko`)** shipped first, followed by wave-2 global locales (`ja`, `zh-Hans`, `zh-Hant`, `es`, `fr`, `de`, `sv`) and a documented community translation contribution path.
  - Automatic system locale detection plus manual language picker in **Settings > General**, persisted in SQLite and applied live without restarting.
  - Locale-aware date, time, number, and currency formatting via `Intl`, per-script font fallbacks (bundled Inter + Pretendard for Latin/Korean plus CJK/global fallbacks), and RTL layout readiness (`dir` + logical CSS properties).
  - Automated unit tests that fail on missing keys, orphan keys, or mismatched interpolation placeholders across locale catalogs.

---

## Phase 2: Intelligent Model Routing & Usage

**Goal:** Let Solum automatically choose the right CLI-backed model for each task while respecting remaining quotas, rate limits, and budgets — and show users exactly what is happening.

### 2.1 Auto Model Routing & Real/Estimated Usage Tracking (#6)
- **Acceptance Criteria:**
  - Strict CLI-first execution across `claude`, `codex`, `grok`, `gemini`/`agy`, `cursor-agent`, and `ollama`; GPT/OpenAI-only option to switch between Codex CLI (default) and ChatGPT OAuth.
  - In the chat, the person picks provider, model and thinking, or **Quota**, which goes by the remaining provider quota/rate-limit headroom. Workers and jobs choose per task type (coding, analysis, quick lookup, local/private) by capability and the same headroom.
  - Automatic fallback when a provider is rate-limited, exhausted, or over budget, with recorded routing rationale.
  - Manual overrides per provider/task type, priority order, reasoning effort, and per-model budgets.
  - Real usage & quota reading where CLIs expose it (tokens, requests, cost, reset timestamps), and clearly labeled `estimated` metrics otherwise.
  - Full test coverage for routing, fallback, overrides, CLI-only enforcement, and usage tracking.

### 2.2 Usage Dashboard & Compact Main-UI Usage Indicator (#7)
- **Acceptance Criteria:**
  - Dedicated Usage view showing usage per model/provider over time, remaining quota bars, reset countdowns, and a mark on numbers that Solum estimates.
  - Auto-routing decision log explaining which model handled each task and why.
  - Compact usage indicator in the main UI chrome linking directly to the Usage view.

---

## Phase 3: Extensible Memory, Retrieval & System Harness

**Goal:** Give power users full control over how memory is stored, how context is retrieved, and what standing instructions govern every model call.

### 3.1 Pluggable Memory Backend SDK & Custom Memory Systems (#8)
- **Acceptance Criteria:**
  - Documented `MemoryBackend` plugin interface & SDK contract (write, search, read, migrate, health/stats) plus a starter template.
  - Users can create or register custom memory backends beyond Memory Forest and LLM Wiki without modifying core code.
  - Contract test suite verifying custom backend compliance.

### 3.2 Configurable Retrieval Pipeline (#9)
- **Acceptance Criteria:**
  - Configurable retrieval modes in Settings > Memory: **Hybrid** (keyword/BM25 + vector + hierarchy walk + rerank, default), **Keyword/BM25 only**, **Vector only**, and **Hierarchy walk only**.
  - Tunable component weights, top-k, and rerank toggle persisted in SQLite, with score breakdown behind progressive disclosure.

### 3.3 User-Editable System Harness (#10)
- **Acceptance Criteria:**
  - Aria-charter-style global System Harness injected into every model call, editable in Settings.
  - Per-model and per-agent overlays, version history with rollback, and a live **Final Prompt Preview**.

---

## Phase 4: Reprise Parity (Screen, Timeline, Meetings & Captions)

**Goal:** Absorb every Reprise feature natively into Solum so users get full local-first screen memory, timeline overlay, automatic meeting recording, live captions, and meeting assistant in one app — respecting excluded-app/notification privacy filters and configurable global shortcuts in Settings.

### 4.1 Native Screen Recording & Changed-Tile On-Device OCR (#11)
- **Acceptance Criteria:**
  - Periodic ScreenCaptureKit still-frame capture with macOS permission checks.
  - 32px changed-tile incremental Vision OCR with scroll carryover, Korean + wide-script support, and browser URL capture.
  - Excluded-app and excluded-notification filters enforced **before any persistence or memory ingest** — screenshots/audio bytes, temporary persisted artifacts, metadata and indexes, not only OCR text or the search index (owner decision 11; README); pause/resume controls.

### 4.2 Global-Shortcut Full-Screen Timeline Overlay (#12)
- **Acceptance Criteria:**
  - Configurable global hotkey (Settings) popping up the full-screen timeline overlay over any app.
  - App icons & icon-derived colors, calendar jump, compressed recording gaps, 30-second scrubbing, full-width smooth scrolling, and lower timeline transcription bar.

### 4.3 Automatic Meeting Detection, Recording, Transcription & Summary (#13)
- **Acceptance Criteria:**
  - Auto-detect meeting start/end (plus manual hotkey & notification), record mic + optional system audio.
  - Immediate post-recording transcription (Apple on-device, local Whisper, or configured provider), renamable speaker labels, automatic decision/action-item summaries into Memory Hub, inline playback & timestamp seeking.

### 4.4 Live Translated Captions Overlay (#14)
- **Acceptance Criteria:**
  - Floating always-on-top captions over every app and full-screen video with real-time translation (Apple on-device on macOS 26+ or configured provider).
  - Configurable toggle hotkey, Move Captions positioning, and customizable text size, color, background, and line count.

### 4.5 Live Meeting Assistant Overlay (#15)
- **Acceptance Criteria:**
  - Configurable hotkey, auto-answer after configurable silence pause (e.g., 2.5s), one-click full answer for latest turn, and answered-line deduplication.

### 4.6 Encrypted Local Vault, Bookmarks, Disk Saver & Saved Search History (#16)
- **Acceptance Criteria:**
  - Local keyword search (with Korean particle matching) + AI query planning + source-linked answers + saved search history reopening prior results without re-running.
  - Bookmark protection against archival/pruning, Disk Saver storage audit, and optional SQLCipher + AES-GCM local encryption.

---

## Phase 5: Live Messaging, External Agents & Autonomous Scheduler

**Goal:** Replace remaining v0.1 stubs with live background services so Solum coordinates external channels, remote agents, and scheduled runs end-to-end.

### 5.1 Live Messaging Channel Adapters (#17)
- **Acceptance Criteria:**
  - Working adapters for Telegram and Slack (plus extensible connector interface for Discord, WhatsApp, and iMessage bridges).
  - Every inbound message tagged as untrusted external content and enforced by ProvenanceGate.

### 5.2 External Agent Service Adapters (#18)
- **Acceptance Criteria:**
  - Live Grok Bot VM connector (health, task dispatch, artifact sync).
  - Extensible connectors for Muse, Pickle, and generic external MCP agent services.

### 5.3 Autonomous Cron & Event Scheduler Daemon (#19)
- **Acceptance Criteria:**
  - Real background cron/interval scheduler inside `@solum/daemon` with timezone support and missed-run handling.
  - Single-owner enforcement retained across the daemon and external schedulers, not only cron/missed runs: a restart/concurrent-claim test distinguishes no duplicate runs from no lost runs.
  - Automated nightly consolidation and eval runs with historical score tracking.

---

## Phase 6: Packaging & Release

**Goal:** Ship an install-and-it-just-works macOS release.

### 6.1 macOS `.app` / `.dmg` Packaging & Zero-Config Startup (#20)
- **Acceptance Criteria:**
  - Tauri v2 production `.app` and `.dmg` bundle with managed daemon sidecar lifecycle.
  - First-run auto-discovery of installed CLIs/Ollama and instant workspace creation.

### 6.2 Release Prep (#21)
- **Acceptance Criteria:**
  - Zero personal paths, secrets, or private data in repository history or docs.
  - Security audit of ProvenanceGate, MCP endpoints, and filesystem boundaries.
  - Polished README, architecture visuals, CONTRIBUTING.md, and owner sign-off before making the repository public.

---

## Workflow Rules

1. **One feature per branch, one PR per feature.** Never push directly to `main`.
2. **Every PR links its GitHub Issue** (`Closes #<n>`), includes verification test output, and attaches before/after screenshots for UI changes.
3. **Independent review before merge.** A PR is merged once all active independent reviewers and its author give FINAL on the same head, the branch is verified against current `main`, and all required checks pass; a standing HOLD blocks the merge until it is resolved or withdrawn (see [`CONTRIBUTING.md`](../CONTRIBUTING.md)). Releases, tags and making the repository public are the owner's.
4. **Packaged app gate (#327).** Desktop UI, native shell and real provider changes carry packaged-app evidence, not only green jsdom/`cargo test` CI (see [`docs/packaged-verification.md`](packaged-verification.md)).
