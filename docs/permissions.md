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

Targets are canonical and ambiguous input is refused, never widened:

- **Folders** (`read_files`, `write_files`): an absolute path only — a POSIX path starting with `/` or a Windows drive
  path such as `C:/work`. Forward slashes, no trailing slash (a drive root is kept as `C:/` and normalising it again
  is a no-op), no empty segment, no `.` or `..` segment, no wildcard. Leading/trailing whitespace is refused rather
  than trimmed, and a POSIX path containing a backslash is refused as ambiguous (a backslash is only a separator in a
  Windows drive path). A Windows path also refuses a colon segment (alternate data stream, `file.txt:stream`), a
  segment ending in a dot or space, and reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`,
  `LPT1`–`LPT9`, with or without an extension). A path with a Windows drive letter is compared without case. A
  relative path or a UNC path is rejected. A folder grant covers the folder and everything under it, and never a
  sibling with the same text prefix (`/Users/amy/Documents` does not cover `/Users/amy/DocumentsBackup`). The
  executor that acts on an allow must resolve symlinks/reparse points and re-check the folder identity at the moment
  it acts (this store validates the path spelling only).
- **Hosts** (`network`): a lower-case host name, optionally with a port (`1`–`65535`, checked and dropped), without
  scheme, path, user name or wildcard; bracketed IPv6 literals are accepted. A scope may be a plain host or `*.host`,
  which covers subdomains only, not `host` itself.
- **Commands** (`run_commands`): one exact line; `*` as a scope covers any command.
- **Outside actions** (`send_messages`, `outside_action`): `<action>:<target>` with a lower-case action name and a
  non-empty target (for example `email:amy@example.com`). The target must be exact — no `*` or `?`. The action and
  target must match a standing rule exactly; a wildcard standing allow is rejected for them.

All text refuses control characters and is bounded (subject id 200, target 1000, actor 200 characters).

## How a request is decided

The caller calls `PermissionStore.evaluate(request)` before it acts:

1. A matching `deny` grant → **deny**. The reason starts with `Denied:` so the model can be told, and a `denied` entry
   is written to the permission audit log.
2. A matching allow grant → **allow**, trying `once` before `always` whichever was created first. A `once` grant is
   spent only by a request for exactly the target it was granted for (never a child folder or another host), by a
   delete that must affect exactly one row; if it cannot be spent the request is `ask`, never an allowance.
   An `always` grant covers its scope and gets its `lastUsedAt` and `useCount` updated. Either way a `used` entry is
   written.
3. Otherwise → **ask**. The caller shows the person the exact capability and target and records the answer with
   `PermissionStore.decide(request, choice, { scope })`:
   - `allow_once` → a `once` grant for the exact target;
   - `always_allow` → a standing allow for `scope` (which must cover the requested target);
   - `deny` → a standing refusal.

Every decision that changes a grant and its audit entry runs in one transaction: if the audit write fails, the grant
write is rolled back with it. `revoke` and `resetAll` check the actor before anything changes.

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
