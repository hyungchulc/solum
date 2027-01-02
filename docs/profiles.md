# Project profiles

Issue #187. Different projects need different setups: a work project may use only certain models, skills and MCP
servers, and memory may need to stay separate. A project profile is a named set of those choices that a folder can be
bound to.

This page covers the core model that exists today (`packages/core/src/profiles/projectProfiles.ts`). The Profile
switcher and Settings screen, and the code that applies a profile of a folder to routing, tools and memory are
later slices of #187. A project that is a record has a profile with its own id. Of that one, Solum reads
`privacy.privateMode` and `allowedProviders` today, and both only take away ([projects.md](projects.md#what-a-project-may-use)).
That page also says how those two go into a file, and from a file or another project into this one.

## What a profile holds

`ProfileOverrides` — anything left out is inherited:

- `models`: `routingMode` (`quota` / `manual`; `auto` of an earlier version is `quota`), `defaultProvider`, `reasoningEffort`, `taskOverrides` (per task
  category: `chat`, `coding`, `analysis`, `quick_lookup`, `local_private`) and `monthlyBudgetUsd`. Task routes merge
  per task, so a child can change only `coding`.
- `allowedProviders`: provider ids this project may use (the whole list is replaced when set).
- `enabledSkills`, `enabledMcpServers`: ids enabled in this project (whole list replaced when set).
- `memory`: `activeSystem` (`memory-forest`, `llm-wiki` or `custom:<id>`) and `retrievalMode`.
- `memoryScope`: `{ "kind": "workspace" }`, `{ "kind": "folder", "folder": "…" }` or
  `{ "kind": "plugin", "pluginId": "…" }` — replaced as a whole when set.
- `harness`: System Harness rules by scope. Each scope is replaced on its own; rules text follows the harness limit
  (20 000 characters). A scope must be one that Solum actually uses (`global`, `task:<category>`, a provider id, or
  `ollama/<model>`); anything else, including `__proto__`, `constructor`, `prototype`, is refused.
- `privacy`: `privateMode` (only `true`, because a profile can only switch it on), `gateStrictness` (`strict` / `standard`), `keepSentText`, `flagSuspiciousDirectives`.

Unknown keys, wrong types, control characters and out-of-range values are refused (`validateProfileOverrides`). A
profile carries settings and extension choices only: it cannot name a permission grant or another unknown field, so
applying one can never grant a capability by itself.

## Inheritance

The profile `default` always exists and holds the workspace's base overrides. Every other profile inherits from it
unless it names another parent (`extends`). `resolve(id)` walks from the profile up to its root (the `chain`, for
example `[workId, "default"]`), merges from the root down, and returns:

- `values` — the merged `ProfileOverrides`;
- `sources` — which profile set each dotted path (`models.routingMode`, `privacy.keepSentText`, `harness.global`,
  `enabledMcpServers`, `memoryScope`, …), for the "from profile X" label and its reset.

Objects merge key by key; arrays, `memoryScope` and harness scopes replace what the parent had. Changing a parent is
checked **before** anything is written and inside one transaction: a profile cannot inherit from itself or create a
loop, a missing parent is refused, the default profile cannot be deleted or inherit from another profile, and a profile
another profile inherits from cannot be deleted until that child is changed or deleted. Creating, updating, deleting
and binding all run in one database transaction, so a refused delete leaves its bindings and profile as they were.

## Folder bindings

`bindFolder(folder, profileId)` binds a folder to a profile, `unbindFolder(folder)` removes the binding, and
`profileForFolder(folder)` returns the profile of the longest bound folder that covers the path — a sibling with the
same text prefix (`/Users/amy/work` vs `/Users/amy/workforce`) does not match — or `default` when none does.
Folders are canonical absolute paths only: forward slashes, no trailing slash (a drive root is kept as `C:/` and
normalising it again is a no-op), no empty segment, no `.` or `..` segment, no wildcard. Leading/trailing whitespace
is refused rather than trimmed, and a POSIX path containing a backslash is refused as ambiguous (a backslash is only
a separator in a Windows drive path). A Windows path also refuses a colon segment (alternate data stream), a segment
ending in a dot or space, and reserved device names (`CON`, `NUL`, `COM1`, …). A relative path or a UNC path is
refused rather than guessed. Deleting a profile removes its bindings in the same transaction. The executor that
later applies a profile to a folder must resolve symlinks/reparse points and re-check the folder identity at the
moment it acts (this store validates the path spelling only).

## Export and import

`exportProfile(id)` writes a JSON file (`format: "solum-project-profile"`, `version: 1`) with the profile's name and
its **effective** overrides (own overrides over its parents), so a team can share one. `importProfile(json)` checks the
strict envelope (only `format`, `version`, `name`, `overrides`; at most 5 MB, which holds the largest valid profile —
100 harness scopes × 20 000 characters; overrides validated) and by default
creates a **portable snapshot**: an independent profile that carries exactly the exported effective values and does
not inherit this workspace's default profile, so the destination default's broader model, memory or privacy settings
are never picked up silently. Pass `{ inheritDefault: true }` to make it a child of this workspace's default instead.
An optional `name` overrides the file's name. Exporting then importing gives the same effective values.
`exportProfile` checks the flattened values against the exact import schema and the 5 MB serialized bound first, so
a profile that could not be imported (e.g. a parent and child together holding more than 100 harness scopes, or rules
that grow past 5 MB once escaped in JSON) is refused explicitly rather than written as an unreadable file.

## Turning a profile into settings

`settingsPatchFor(values)` returns the `SettingsPatch` part of a resolved profile — `models`, `memory` and `privacy` —
so a caller can apply it through the normal settings path. The fields that are not Solum settings (`allowedProviders`,
`enabledSkills`, `enabledMcpServers`, `memoryScope`, `harness`) stay in `ResolvedProfile.values` for the code that
reads them. `settingsPatchFor` only builds the patch; it does not apply it. Applying a profile is a settings change
that goes through the normal user-approved settings path (agents can change only `appearance.*`), so a profile can
never relax mandatory workspace gates or privacy settings by itself; the user's own action is needed for that.
