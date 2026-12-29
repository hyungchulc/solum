# Permissions center

Issue #188. One place that remembers what an MCP server, skill, connector or agent may do, until when, and when it
last did it. Everything in this document lives in One DB of the workspace; nothing is sent anywhere.

This page covers the core model that exists today (`packages/core/src/security/permissions.ts`). The Settings screen,
the daemon routes and the interception of MCP tool calls and agent actions that will call it are still to come, so
until then nothing in the app asks through this store.

## What a permission is

A grant belongs to one **subject** and one **capability**:

- Subject kinds: `mcp_server`, `skill`, `connector`, `agent`, each with its own id (the server id, the skill id, and so on).
- Capabilities: `read_files`, `write_files`, `network`, `run_commands`, `send_messages`, `outside_action`.

A grant has a **scope** and a **mode**:

| Mode | Meaning | Scope |
|---|---|---|
| `once` | Allow once. The next matching request uses it up. | The exact requested target |
| `always` | A standing rule until revoked. | A folder prefix (`read_files`, `write_files`), a host or `*.host` (`network`), an exact command (`run_commands`), or the exact outside action and target (`send_messages`, `outside_action`). `*` covers everything except outside actions. |
| `deny` | A standing refusal. It always wins over an allow. | Same as `always`; `*` refuses the whole capability, including outside actions. |

Targets are normalised before they are compared: paths use forward slashes, have no trailing slash, and a path with a
Windows drive letter is compared without case; hosts are lower-case without a port. A folder grant covers the folder and everything under
it, and never a sibling with the same text prefix (`/Users/amy/Documents` does not cover `/Users/amy/DocumentsBackup`).
A `*.example.com` host grant covers subdomains only, not `example.com` itself.

## How a request is decided

The caller calls `PermissionStore.evaluate(request)` before it acts:

1. A matching `deny` grant → **deny**. The reason starts with `Denied:` so the model can be told, and a `denied` entry
   is written to the permission audit log.
2. A matching allow grant (`once` first, then `always`) → **allow**. A `once` grant is deleted as it is spent; an
   `always` grant gets its `lastUsedAt` and `useCount` updated. Either way a `used` entry is written.
3. Otherwise → **ask**. The caller shows the person the exact capability and target and records the answer with
   `PermissionStore.decide(request, choice, { scope })`:
   - `allow_once` → a `once` grant for the exact target;
   - `always_allow` → a standing allow for `scope` (which must cover the requested target);
   - `deny` → a standing refusal.

Outside actions (`send_messages`, `outside_action` — send, post, delete, pay) always fall through to **ask** unless the
person already made a standing rule for that exact action and target. A wildcard standing allow is rejected for them.

`list()` returns every grant (newest first, optionally by subject and capability) with when it was granted, when it
was last used and how many times, for the review screen and its Revoke buttons. `revoke(id)` removes one grant,
`resetAll()` clears every subject's grants, and `listAudit(limit)` returns the audit log: `granted`, `denied`, `used`,
`revoked` and `reset` entries, newest first.

## What this does not do

- It does not replace the provenance gate (`packages/core/src/security/provenanceGate.ts`). Content from tools, web
  pages and messages is still untrusted data and cannot authorize an action; both checks apply.
- It does not intercept anything by itself yet: an MCP tool call, skill, connector or agent has to call `evaluate()`
  and then act on the answer. Wiring those call sites, the `/api/permissions` routes and the Settings screen are the
  next slices of #188.
- It does not show the permissions a skill or marketplace item asks for before install; that comes with the
  marketplace work.
