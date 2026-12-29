# Permissions center

Issue #188. One place that shows what an MCP server, skill, connector or agent may do, since when, and when it
last did it, and takes it back. Everything in this document lives in One DB of the workspace; nothing is sent anywhere.

There are two kinds of permission, one list and one log:

- **Switches of features.** A tool of an MCP server, a connected chat, a memory folder, the default model and the
  like have a switch in their own feature. The feature decides by that switch, and only that switch. See
  [The screen](#the-screen).
- **Rules** in the store of this page (`packages/core/src/security/permissions.ts`), for whoever has no switch of its
  own. Nothing in the app asks this store yet, so nothing makes a rule either. The screen, the log, taking back and
  a restore cover rules already.

## The screen

**Security → What you have allowed**, also from Settings → Privacy & Security, lists both kinds
(`packages/daemon/src/permissions.ts`, `GET /api/permissions`). Each entry is read from its feature or from the store at
that moment. There is no copy that could say something else, and nothing can be allowed there.

- `POST /api/permissions/revoke` takes back the entries as the app has shown them, each with its `id` and its `revision`
  (a digest of what the permission is now: its level, the tool's digest, the destination, the models and so on). A switch
  is moved by the switch of its feature, a rule with `revoke`. When an entry has changed meanwhile — the default model is
  another one now, a tool was described differently and allowed again, its level changed — it is **not** taken back: it is
  named in `failed` with `It has changed since you saw it, so it was not taken back. Look at it again.`, and the answer carries
  the new list. So what another window allowed meanwhile stays and shows up. The request needs `X-Solum-Request: 1`, because
  going back to another memory can start the program that reads it.
- One that fails keeps no other from being taken back. The answer names it with the reason, and also one that is still
  there at the end, such as when another window allowed it again at the same moment.
- **Take everything back** leaves refusals (`deny`) alone, because without one a request would be asked again. Each
  refusal can be removed by itself.
- What this means for something that is running is in [security](security.md#what-is-allowed-and-taking-it-back).
- An address is shown without what follows a `?`, and in a command the value of an option or a variable that is
  called like a key is `[redacted]`. A secret in another place, such as the path of an address, is not recognized.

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
was last used and how many times, for the screen. `revoke(id)` removes one grant and `resetAll()` clears every
subject's grants, refusals included. The screen does not use `resetAll()`, for the reason above.

## The log

`permission_audit` is the one log, for rules and for switches. `history()` reads it in pages for the app
(`GET /api/permissions/log`), and `listAudit(limit)` returns the newest entries. Agents have no tool for it.

| Event | Written when |
|---|---|
| `granted`, `revoked` | A rule was made or removed, or a switch is another than the last time that Solum looked. |
| `used`, `denied` | A rule or a switch let something through or refused it, or the user refused a call. |
| `reset` | `resetAll()` was called. |
| `began`, `found` | Solum looked at the switches for the first time, and what was on already. Nobody knows since when. |

An entry about a switch has no capability. Its `subject_kind` and `subject_id` are the id on the screen (`mcp:<server>:<tool>`,
`agents-write`, ...), `target` is the name of the server, tool or messenger, and `mode` is what the switch was from then on:
`off`, `ask`, `on` or `free`. It never has what was asked, sent or answered. Such an entry is only a record: `evaluate()` and
`list()` do not read it, and no feature does.

What looks like a key in a command is not written into the log. The rule itself keeps the whole command, because it has to
match exactly. `granted`, `revoked`, `began` and `found` stay for good, because they say since when something is as it is. Of `used`
and `denied`, the last 1,000 of each subject kind stay, and beyond that the last one of each subject and actor.

## After a restore

A yes counts only where it was given. `restorePermissions` removes every `once` and `always` rule of the backup and writes that
down. Refusals of the backup stay, and those of this workspace are added. The log is that of the backup. For the switches, see
[backups](backups.md).

## What this does not do

- It does not replace the provenance gate (`packages/core/src/security/provenanceGate.ts`). Content from tools, web
  pages and messages is still untrusted data and cannot authorize an action; both checks apply.
- The store intercepts nothing by itself: a skill, connector or agent has to call `evaluate()` and then act on the
  answer. No such call exists yet. Tools of MCP servers in the chat ask with a question of their own, which shows the
  exact input and offers Allow once, Always allow this tool and Do not allow. That yes covers the tool, as its server
  describes it now (its digest). For a tool that only reads and says that it does not reach outside, it covers any input.
  **For a tool that changes something or reaches outside, it covers only the exact call that was shown — its input and the
  tool's digest — under the same user message.** Another input, another recipient, or any other user message (also one that
  says not to send) asks again. In a chat with a [project profile](profiles.md) that is so for every tool, and only under this profile. The number of exact calls a tool may run is shown as `exact`. The call then goes through
  the execution gate as `approved_plan` bound to that call, never as `user_direct`.
- Agents that connect to Solum over MCP get no question on first use. They have the three switches on the screen.
- It does not show the permissions a skill or marketplace item asks for before install; that comes with the
  marketplace work.
