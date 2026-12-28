# Solum

**Solum** is an open-source, local-first **Agent OS** desktop workspace. It brings multi-model AI chat, a Notion-like One Database (Table, Calendar, Board, and agent-drawn Live Dashboards), pluggable memory (**Memory Forest** + **LLM Wiki**), a unified scheduler with built-in **Nightly Maintenance & Evals**, **Reprise** screen/audio capture absorption, and a structural **Provenance Execution Gate** into one calm desktop app.

Built as a public product from day one with zero hardcoded personal paths.

---

## Screenshots

### Home Chat & Agent-Drawn Live Dashboard
![Home Chat and Live Dashboard](screenshots/01-home-chat.png)

### One Database (Table, Calendar, Board, Dashboard)
![One Database](screenshots/02-one-db.png)

### Pluggable Memory Hub (Memory Forest & LLM Wiki)
![Memory Hub](screenshots/03-memory-hub.png)

### Unified Scheduler, Nightly Maintenance & Evals
![Unified Scheduler and Evals](screenshots/04-scheduler-evals.png)

### Connections, Reprise Absorption & Agent Services
![Connections and Reprise Absorption](screenshots/05-connections-reprise.png)

### Privacy Exclusions & Provenance Execution Gate
![Security and Provenance Gate](screenshots/06-security-gate.png)

---

## Core Capabilities

- **One Database, Four Views**: Tasks, events, notes, projects, captures, and live dashboards live in one local SQLite (WAL) store via Node's built-in `node:sqlite`—no native C++ build friction. Switch between Table, Calendar, Board, and Dashboard views, or drag and drop files, images, and folders onto chat or records.
- **Agent-Drawn Live Dashboards**: Ask Solum in chat to create a dashboard and it generates a declarative widget spec bound to live One-DB queries.
- **Pluggable Memory Behind One Contract**:
  - **Memory Forest** (default): Automatic hierarchical Markdown (`01-xltm` through `05-daily`) hidden behind the UI, with owner approval queues for upper-layer writes.
  - **LLM Wiki**: Karpathy-style interlinked Markdown wiki (`index.md`, `entities/`, `topics/`, `log.md`) with automatic index & log maintenance.
  - **Your own**: a [memory plugin](docs/memory-plugins.md) of one short file.
  - Connect existing directories, start fresh, or migrate cleanly between Memory Forest and LLM Wiki.
- **Reprise Absorption**: Migrate existing Reprise SQLite or JSONL exports directly into Solum's One-DB and active memory search index (tagged as `ocr` provenance and filtered by `Exclude App` rules). Built-in capture controller interface included.
- **Unified Scheduler + Nightly & Evals**: Enforces one executor owner per job, detects schedule overlaps, and ships with first-class `nightly_maintenance`, `retrieval_eval` (Top-1 / Top-3 / Hit@5), and `answer_eval` jobs.
- **MCP Server & Agent Services**: Exposes a JSON-RPC 2.0 MCP endpoint (`POST http://127.0.0.1:47821/mcp` and `solum-mcp` stdio) so **Grok Bot**, Claude Code, Codex, Cursor, or local models can connect out of the box. Includes adapters for **Grok Bot** (+ optional Tailscale SSH VM bridge), **Meta Muse**, **Pickle**, generic MCP/Webhook agents, and public API channel stubs (**Telegram**, **Slack**, **WhatsApp**, **iMessage**).
- **Hard Security Invariant (Provenance Execution Gate)**: Only `user_direct` or target-bound `approved_plan` requests can authorize outbound or mutating actions. Content from `web`, `mail`, `message`, `notification`, `ocr`, `file`, `tool_output`, and external `agent_service` calls is treated as untrusted data and blocked at the execution gate. `Exclude App` and `Exclude Notifications` rules filter sensitive data *before* storage.

---

## Architecture

```mermaid
flowchart LR
  UI["apps/desktop<br/>React 19 + Vite + Tauri v2 shell<br/>Home · Search · One DB · Memory · Scheduler · Rules · Connections · Usage · Security"]

  subgraph daemon["packages/daemon — solumd (127.0.0.1:47821)"]
    REST["REST /api/*"]
    MCP["MCP JSON-RPC /mcp + stdio"]
  end

  subgraph core["packages/core — @solum/core"]
    Gate["Provenance Execution Gate<br/>+ pre-ingest exclusions"]
    DB[("One DB — node:sqlite WAL")]
    Mem["MemoryHub<br/>Memory Forest · LLM Wiki · plugins"]
    Sched["Scheduler · nightly maintenance · evals"]
    Models["Model router + System Harness"]
    Capture["Reprise import / capture boundary"]
  end

  CLIs["Installed official CLIs · Ollama"]
  Agents["External agents<br/>Grok Bot · Claude Code · Codex · generic MCP"]

  UI -->|"fetch"| REST
  Agents -->|"MCP"| MCP
  REST --> Gate
  MCP --> Gate
  Gate --> DB
  REST --> Mem
  REST --> Sched
  REST --> Models
  REST --> Capture
  Mem --> DB
  Capture --> DB
  Models --> CLIs
```

`apps/desktop` is a thin React client. `solumd` owns all state in the local One DB and exposes it to the app over loopback REST and to agents over MCP. `@solum/core` holds the memory, retrieval, scheduler, harness, model-routing, security and capture logic as plain Node libraries. Everything that comes from outside is tagged with its provenance and must pass the execution gate before it can cause an action. See [Architecture & Owner Decisions](docs/decisions.md) and [Security Boundaries](docs/security.md).

---

## Quick Start

### Prerequisites
- **Node.js >= 22.13** (tested on Node 24)
- **pnpm >= 10**
- *(Optional, for native desktop builds)* **Rust + Tauri v2** system prerequisites

### Install & Run (Web / Dev Mode — 30 seconds)

```bash
git clone https://github.com/hyungchulc/solum.git
cd solum
pnpm install
pnpm build
pnpm dev
```

Open `http://127.0.0.1:1420` in your browser. The local daemon `solumd` starts automatically on `http://127.0.0.1:47821` and stores workspace data in `~/.solum` (override with `SOLUM_WORKSPACE_DIR`).

### Run as a Native Desktop App (Tauri v2)

```bash
pnpm tauri:dev
# or build a native installer:
pnpm tauri:build
```

### Connect Grok Bot or Any MCP Client

Point your MCP client at Solum's local endpoint:

```json
{
  "mcpServers": {
    "solum": {
      "url": "http://127.0.0.1:47821/mcp"
    }
  }
}
```

Or over stdio:

```bash
node packages/daemon/dist/mcpStdio.js
```

---

## Testing & Verification

```bash
pnpm typecheck
pnpm build
pnpm test
```

---

## Documentation

- [Product Design](docs/design.md)
- [Design System](docs/design-system.md)
- [Internationalization and translation](docs/i18n.md)
- [Engineering Blueprint](docs/blueprint.md)
- [Architecture & Owner Decisions](docs/decisions.md)
- [Memory Plugins](docs/memory-plugins.md)
- [Security Boundaries](docs/security.md)
- [Roadmap](docs/ROADMAP.md)
- [Release Checklist](docs/release-checklist.md)
- [Contributing](CONTRIBUTING.md)

## License

MIT
