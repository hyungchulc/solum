# Usage-aware routing and CLI execution

Solum executes Claude, Codex, Grok, Antigravity (`agy`), Cursor, and Ollama through their installed CLI binaries and existing CLI login. Detection checks PATH, not authentication. Execution uses argument arrays without a shell, credential reads, provider API calls, or permission bypass flags. Ollama uses its local server and an already installed model; Solum does not pull models. Solum Local remains the offline search/dashboard fallback.

`models.openaiAuthMode` is the only authentication preference. `chatgpt-oauth` remains staged; choosing it does not launch a login flow or replace the working Codex CLI path. Other providers have no app-side OAuth setting.

Auto routing scores task capability, configured priority, task overrides, and estimated quota headroom. It excludes unavailable CLIs, cooldowns, exhausted quotas, and paid providers when the recorded monthly budget is spent. Private tasks only use Ollama or Solum Local. Choosing a specific provider in chat is a per-request manual override; choosing Auto opts back into scoring. In Manual mode, the task override precedes the default provider. Disabling rate-limit fallback surfaces the error instead of switching providers. A zero budget disables the monetary cap. The built-in local fallback remains available if every CLI fails.

## Accounting and provenance

- `model_usage` stores every tracked attempt, including errors and rate limits. `routing_decisions` records routing even when usage tracking is disabled. `provider_cooldowns` survives restarts; expired cooldowns no longer affect selection.
- A usage row is **measured** only if the CLI reports both token counts and cost (local model cost is zero). Missing token counts use a character estimate of one token per four characters. Missing external cost uses a planning estimate of $3 per million input tokens and $15 per million output tokens. These are not provider price quotes or subscription charges.
- External request ceilings currently use an explicitly **estimated** 1,000 requests per billing window. They are not account quotas obtained from providers. Local providers have no request ceiling. Aggregate snapshots that include these estimated ceilings remain **estimated**, even if all recorded token usage was measured.
- Billing windows use UTC and `usage.resetDayOfMonth`, clamped to the last day of shorter months. The daily chart includes the last 30 days, independent of the monthly billing boundary. Future-dated usage is excluded.
- Turning tracking off stops new usage rows. Routing can only enforce the budget against previously recorded activity; the dashboard shows that tracking is paused.

## API

- `GET /api/bootstrap` includes `usageSummary`.
- `GET /api/usage` returns totals, daily history, provider health, and recent decisions.
- `POST /api/models/route` accepts `{ message, modelId?, record? }`; previews are read-only unless `record` is true.
- `POST /api/usage/cooldown` accepts `{ providerId, durationSec?, reason?, clear? }`. Duration defaults to 60 seconds and is capped at one day. Zero or `clear: true` clears it. Live CLI rate limits also establish a 60-second cooldown.
- `POST /api/chat` returns the actual provider, routing decision, and updated summary. Auto mode can retry another CLI after failure; manual rate-limit retry follows the fallback preference.
- MCP `usage_summary` is read-only and includes provider health.

The desktop Usage view loads charts only when opened, retains the six existing views, supports English/Korean and both themes, and links to Settings > Models. EvilCharts MIT attribution is included in source and the distributed `licenses/EvilCharts.LICENSE` asset.

## Validation

Run `pnpm build`, `pnpm typecheck`, and `pnpm test`. CLI tests inject controlled output and do not spend account quota. Daemon tests use ordinary loopback HTTP where available. If the sandbox refuses socket binding with `EPERM`, they use paired in-memory streams with Node's real HTTP parser and the same production request handlers. That fallback validates HTTP behavior, but does not exercise OS socket binding or real provider logins.
