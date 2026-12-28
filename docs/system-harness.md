# System Harness

Settings → Models contains the System Harness editor below model routing. Edit the
global charter, select model or agent overlays, and choose **Save version**. These
edits are explicit versioned saves, independent of the other settings' autosave.
Preview uses the same pure composition function as model execution and includes
unsaved edits immediately. Agent targets support custom roles such as `review`.

Each invocation composes these layers in order:

1. Global System Harness, including an empty charter if the user cleared it.
2. The enabled, nonblank overlay for the actual provider.
3. The enabled, nonblank overlay for the explicitly selected agent, if supplied.
4. The fixed provenance and untrusted-content boundary.

The `default` agent overlay is an explicit target, not an implicit fallback. A chat
pins one saved version for its entire request and recomposes the model layer for
every fallback attempt. Responses expose `harnessVersion`. Solum Local remains a
deterministic workspace responder: it exposes the composed policy and version but
does not interpret arbitrary custom instructions.

CLI invocations contain separate `solum_system_harness`, `solum_user_request`, and
`solum_untrusted_context` blocks. Editable prompt text is markup-escaped; context
is JSON with angle brackets and ampersands Unicode-escaped, so reference text
cannot close the context block. The immutable boundary survives empty edits and
legacy string harness callers. This protects envelope structure; prompt text is
not a replacement for execution authorization. Existing provenance gates and
provider CLI restrictions continue to govern actions.

SQLite stores complete snapshots in `system_harness_versions`. The first read
seeds v1. Every save or restore appends a new monotonically increasing version;
restore retains prior rows and records `restored_from_version`.

## Local REST API

| Route | Body | Result |
| --- | --- | --- |
| `GET /api/harness` | — | Current state and newest-first history |
| `PUT /api/harness` or `PATCH /api/harness` | `globalContent` and/or complete `overlays`, optional `note` | Newly saved state |
| `POST /api/harness/preview` | `providerId`, optional `agentId`, `globalContent`, `overlays` | Composition without saving draft edits |
| `POST /api/harness/rollback` | Positive integer `version` | New version restoring that snapshot |

Bootstrap includes `harness`. Overlay IDs and scope/target pairs must be unique.
Model targets are `claude`, `codex`, `grok`, `agy`, `cursor-agent`, `ollama`, and
`solum-local`. Agent targets use letters, digits, periods, underscores, colons, and
hyphens, starting with a letter or digit. Invalid payloads return 400 without a
saved revision.

MCP exposes only `system_harness_get`, with optional provider/agent preview,
current version, global charter, and active overlay summaries. External
`agent_service` callers have no harness mutation tool, consistent with ADR-004.

## Verification

`pnpm build && pnpm typecheck && pnpm test`

Harness tests use temporary SQLite stores, controlled CLI runners and mocked
desktop HTTP responses. They do not call external model accounts or paid APIs.
