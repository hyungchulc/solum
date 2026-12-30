# Project profiles

Issue #187. Different projects need different setups: a work project may use only certain models and tools, and its memory may
need to stay separate. A project profile is a named set of those choices. Each message goes under one profile, the shared Home
conversation goes on under the profile of its last message until another is chosen, and a folder can be bound to one.

The storage and the rule of inheritance are in `packages/core/src/profiles/projectProfiles.ts`, what a chat with a profile may do
in `profileInUse.ts`, files and what the app shows in `profileFile.ts`, and the routes in `packages/daemon/src/profiles.ts`.

## In the app

- **In the shared Home composer**, once there is a profile besides the default one, a list chooses the profile for the next
  message. A line says what it changes. The conversation goes on under the profile of its last message until another is chosen.
  The choice stays for this workspace on this computer, also after a restart.
- **Settings, Profiles** makes, copies, renames and deletes profiles, binds folders, and exports and imports them. Each setting
  says whether it is as in Settings, from this profile (with a reset) or from the one that it is based on. What does not work here
  is listed on top, such as a model that Settings does not let Auto ask, or a server that is switched off.
- The **default profile** is what Settings says. It holds nothing of its own and is not changed here.

## What a profile changes in a chat

A profile only narrows what the user has allowed for the workspace. Whatever is off there stays off.

| Setting | In a chat with the profile |
|---|---|
| Routing mode, default provider, reasoning effort, choices for roles (such as coding or writing) | Take the place of those in Settings. Solum asks without being told only models that Settings has as default, on the list of Auto, for a role or in the order of a role, or that run here. A choice of the profile for the task comes before that of Settings for a finer role, and nobody is asked for a role whom Settings does not let answer it. A default that is none of these sends nothing. While Settings asks no service by itself (Manual, with a default on this computer: so it is at first, and after the user takes the models back under Security), a profile asks none by itself either, whatever is on the list of Auto. |
| Models it may use | Auto asks these in this order, as far as they are on the user's own list. A model that is picked by hand and is not here is refused. Solum Local always may answer. |
| Monthly budget | The lower one of this and the budget in Settings. Both count what the whole workspace has spent. |
| MCP servers and tools | Only these are offered, and only while they are on under Connections. Whether a tool asks first stays as it is there. **Always allow this tool…** in a chat with a profile covers only the exact call that was shown, under this message and this profile, also for a tool that changes nothing. |
| Read a memory, which memory, a folder of it, search method | What the chat reads. The memory in use elsewhere stays the same. A memory or a folder that is not there is an error, never another one in its place. For a folder, the 100 best pages of the memory are looked through. |
| Only on this computer | Is on, and nobody can switch it off in the chat. So no tool and no search of the web either. |
| Search of the web | "Never" refuses it. Otherwise the user still allows it in the chat. |
| Keep the exact words | "Never" keeps the words of these chats out of the log of what was sent. |
| Rules | Go to the model after the user's own rules, by the same scopes, and win where both differ. Solum's own rules stay first. |

Search and its answers, meetings, jobs, connected messengers and agents over MCP go by Settings, not by a profile.

**No yes goes from one profile to another.** The mark of the tools that the user allows (`grants`) has the profile in it, and the
switches for tools and the web go off when another profile is chosen or this one changes. The app sends the profile with its
digest, which stands for all that it sets, also through the profiles that it is based on. solumd refuses the message when that is
not the same any more, looks again right before each request to a model and each call of a tool, and then sends nothing more. A call that is under way when the profile is changed or deleted ends at once, and
the chat says that it may have done something.

**The profile stays with the conversation as it goes on and with each message.** Each message keeps the ID, the name and the
digest of its profile, and the conversation the last one. A later message goes on under the last profile unless the app names
another, and an answer says when that profile was changed or deleted since. When the user goes on under another profile, messages
from the other ones do not go along, because an answer can repeat what this profile must not see. Imported messages go along under
any profile. After a profile is deleted its messages stay, and a new message is refused until the user has chosen another profile.
A message that waits for a connection waits with its profile. It is held, and not sent, when that was changed or deleted since, or
when the conversation went on under another one. A model that answers here in place of a service is one that the profile uses.
Messages under a profile that reads no memory, another one or only a folder do not go into a Memory Forest that takes every
conversation; with a forest that takes marked messages, the user can still mark them.

## Routes

`GET /api/profiles` · `POST /api/profiles` (`name`, `copy`) · `PATCH /api/profiles/:id` (`version`, and `name`, `extends` or all
of `overrides`) · `DELETE /api/profiles/:id?version=` · `PUT` and `DELETE /api/profiles/:id/folders` ·
`GET /api/profiles/for?folder=` · `GET /api/profiles/:id/export` · `POST /api/profiles/import/preview` and `POST /api/profiles/import`
(`content`, `digest`). `version` is that of the profile as the user saw it; after a change somewhere else the answer is 409. Every
change is in the audit log.

`POST /api/home/ask` takes `profile: { id, digest }` for the shared Home message. Without it, the conversation goes on under the
profile that it went on under last, or the default. The same profile fields apply to a draft choice of the app; a profile changed
or deleted since is refused with 409. `POST /api/chat` (the historical route) takes `profile` as well and otherwise takes the one
of the chat or the profile that the chat's `folder` is bound to.

## Not yet

Skills, a policy of a company (#159) and what else Settings has about roles (#6): presets, the order, the strength and the thinking for each role, the names of models, and what Quota keeps. These go by Settings. `settingsUnder` in `profileInUse.ts` is the one place where the
choice of a model reads the settings of a chat, so another one of these needs its field in the profile and the same narrowing in `listed`.

## What a profile holds

`ProfileOverrides` — anything left out is inherited:

- `models`: `routingMode` (`manual`, `auto`, `quota`, `auto_quota`), `defaultProvider`, `reasoningEffort`, `taskOverrides` (per role: `chat`,
  `coding`, `analysis`, `quick_lookup`, `summary`, `writing`, `local_private`) and `monthlyBudgetUsd`. Task routes merge per task, so a child can change
  only `coding`.
- `allowedProviders`: provider ids this project may use (the whole list is replaced when set).
- `enabledSkills`, `enabledMcpServers`: ids enabled in this project (whole list replaced when set). Nothing uses `enabledSkills`
  yet, so the app does not store it.
- `mcpTools`: the names of the tools that may be used of a server, by its id. A server that is not named has all that are on.
- `memory`: `read` (with `false`, none), `activeSystem` (`memory-forest`, `llm-wiki` or `custom:<id>`) and `retrievalMode`.
- `memoryScope`: `{ "kind": "workspace" }`, `{ "kind": "folder", "folder": "…" }` or `{ "kind": "plugin", "pluginId": "…" }` —
  replaced as a whole when set.
- `harness`: System Harness rules by scope. Each scope is replaced on its own; rules text follows the harness limit (20 000
  characters). A scope must be one that Solum actually uses (`global`, `task:<category>`, a provider id, or `ollama/<model>`);
  anything else, including `__proto__`, `constructor`, `prototype`, is refused.
- `privacy`: `onDeviceOnly`, `webSearch`, `keepSentText`, and `gateStrictness` (`strict` / `standard`) and
  `flagSuspiciousDirectives`, which count for the whole workspace, so the app does not store them in a profile.

Unknown keys, wrong types, control characters and out-of-range values are refused (`validateProfileOverrides`). A profile carries
settings and extension choices only: it cannot name a permission grant or another unknown field, so applying one can never grant a
capability by itself.

## Inheritance

The profile `default` always exists. The app leaves it empty, so that Settings is the base of all others. Every other profile inherits from it unless it names
another parent (`extends`). `resolve(id)` walks from the profile up to its root (the `chain`, for example `[workId, "default"]`),
merges from the root down, and returns:

- `values` — the merged `ProfileOverrides`;
- `sources` — which profile set each dotted path (`models.routingMode`, `privacy.keepSentText`, `harness.global`,
  `enabledMcpServers`, `memoryScope`, …), for the "from profile X" label and its reset.

Objects merge key by key; arrays, `memoryScope` and harness scopes replace what the parent had. Changing a parent is checked
**before** anything is written and inside one transaction: a profile cannot inherit from itself or create a loop, a missing parent
is refused, the default profile cannot be deleted or inherit from another profile, and a profile another profile inherits from
cannot be deleted until that child is changed or deleted. Creating, updating, deleting and binding all run in one database
transaction, so a refused delete leaves its bindings and profile as they were.

## Folder bindings

`bindFolder(folder, profileId)` binds a folder to a profile, `unbindFolder(folder)` removes the binding, and
`profileForFolder(folder)` returns the profile of the longest bound folder that covers the path — a sibling with the same text
prefix (`/Users/amy/work` vs `/Users/amy/workforce`) does not match — or `default` when none does. Folders are canonical absolute
paths only: forward slashes, no trailing slash (a drive root is kept as `C:/` and normalising it again is a no-op), no empty
segment, no `.` or `..` segment, no wildcard. Leading/trailing whitespace is refused rather than trimmed, and a POSIX path
containing a backslash is refused as ambiguous (a backslash is only a separator in a Windows drive path). A Windows path also
refuses a colon segment (alternate data stream), a segment ending in a dot or space, and reserved device names (`CON`, `NUL`,
`COM1`, …). A relative path or a UNC path is refused rather than guessed. Deleting a profile removes its bindings in the same
transaction. solumd binds and looks up what a folder really is (`realpath`), so a link to it is the same folder, and binds only a
folder that is there and belongs to no other profile.

## Export and import

`exportProfile(id)` writes a JSON file (`format: "solum-project-profile"`, `version: 1`) with the profile's name and its
**effective** overrides (own overrides over its parents), so a team can share one. `importProfile(json)` checks the strict
envelope (only `format`, `version`, `name`, `overrides`; at most 5 MB, which holds the largest valid profile — 100 harness scopes
× 20 000 characters; overrides validated) and by default creates a **portable snapshot**: an independent profile that carries
exactly the exported effective values and does not inherit this workspace's default profile, so the destination default's broader
model, memory or privacy settings are never picked up silently. Pass `{ inheritDefault: true }` to make it a child of this
workspace's default instead. An optional `name` overrides the file's name. Exporting then importing gives the same effective
values.

The app writes MCP servers into the file by name (`profileToFile`), without id, address, program or secret, and refuses when two
servers have the same name. A folder of the memory is left out, and `memory.read` is `false` in its place, so that nobody reads
more than was meant. Rules are in the file as they were written. Bound folders are not in it. An import (`readProfileFile`) first
shows all that it would set, the rules word for word, and what it leaves out: servers that are not here by exactly that name, or
several times, and settings that nothing uses. It adds no server and switches nothing on, and makes only what was shown: when the
file or this workspace has changed since, it is refused. The new profile is based on the default one.

`exportProfile` checks the flattened values against the exact import schema and the 5 MB serialized bound first, so a profile that
could not be imported (e.g. a parent and child together holding more than 100 harness scopes, or rules that grow past 5 MB once
escaped in JSON) is refused explicitly rather than written as an unreadable file.

## Turning a profile into settings

`settingsPatchFor(values)` returns the part of a resolved profile that has the form of settings. `settingsUnder(db, profile)` puts
it over the settings for one message, with the lower budget, and with words kept only when both want that. It stores nothing:
choosing a profile never changes the settings of the workspace.
