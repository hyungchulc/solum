# Project profiles

Issue #187. Different projects need different setups: a work project may use only certain models, skills and MCP
servers, and memory may need to stay separate. A project profile is a named set of those choices that a folder can be
bound to.

This page covers the core model that exists today (`packages/core/src/profiles/projectProfiles.ts`). The Profile
switcher and Settings screen, the daemon routes, and the code that applies a profile to routing, tools and memory are
later slices of #187; today nothing in the app reads a profile yet.

## What a profile holds

`ProfileOverrides` — anything left out is inherited:

- `models`: `routingMode` (`auto` / `manual`), `defaultProvider`, `reasoningEffort`, `taskOverrides` (per task
  category: `chat`, `coding`, `analysis`, `quick_lookup`, `local_private`) and `monthlyBudgetUsd`. Task routes merge
  per task, so a child can change only `coding`.
- `allowedProviders`: provider ids this project may use (the whole list is replaced when set).
- `enabledSkills`, `enabledMcpServers`: ids enabled in this project (whole list replaced when set).
- `memory`: `activeSystem` (`memory-forest`, `llm-wiki` or `custom:<id>`) and `retrievalMode`.
- `memoryScope`: `{ "kind": "workspace" }`, `{ "kind": "folder", "folder": "…" }` or
  `{ "kind": "plugin", "pluginId": "…" }` — replaced as a whole when set.
- `harness`: System Harness rules by scope (for example `global`, `task:coding`). Each scope is replaced on its own;
  rules text follows the harness limit (20 000 characters).
- `privacy`: `gateStrictness` (`strict` / `standard`), `keepSentText`, `flagSuspiciousDirectives`.

Unknown keys, wrong types and out-of-range values are refused (`validateProfileOverrides`).

## Inheritance

The profile `default` always exists and holds the workspace's base overrides. Every other profile inherits from it
unless it names another parent (`extends`). `resolve(id)` walks from the profile up to its root (the `chain`, for
example `[workId, "default"]`), merges from the root down, and returns:

- `values` — the merged `ProfileOverrides`;
- `sources` — which profile set each dotted path (`models.routingMode`, `privacy.keepSentText`, `harness.global`,
  `enabledMcpServers`, `memoryScope`, …), for the "from profile X" label and its reset.

Objects merge key by key; arrays, `memoryScope` and harness scopes replace what the parent had. A profile cannot
inherit from itself (checked when resolving, and as a self-parent when updating). The default profile cannot be
deleted or inherit from another profile, and a profile another profile inherits from cannot be deleted until that
child is changed or deleted.

## Folder bindings

`bindFolder(folder, profileId)` binds a folder to a profile, `unbindFolder(folder)` removes the binding, and
`profileForFolder(folder)` returns the profile of the longest bound folder that covers the path — a sibling with the
same text prefix (`/Users/amy/work` vs `/Users/amy/workforce`) does not match — or `default` when none does.
Paths are normalised (forward slashes, no trailing slash, Windows drive-letter paths compared without case).
Deleting a profile removes its bindings.

## Export and import

`exportProfile(id)` writes a JSON file (`format: "solum-project-profile"`, `version: 1`) with the profile's name and
its **effective** overrides (own overrides over its parents), so a team can share one. `importProfile(json)` checks the
format and creates a new independent profile (inheriting from `default`) with those overrides; an optional `name`
overrides the file's name. Exporting then importing gives the same effective values.

## Turning a profile into settings

`settingsPatchFor(values)` returns the `SettingsPatch` part of a resolved profile — `models`, `memory` and `privacy` —
so a caller can apply it through the normal settings path. The fields that are not Solum settings (`allowedProviders`,
`enabledSkills`, `enabledMcpServers`, `memoryScope`, `harness`) stay in `ResolvedProfile.values` for the code that
reads them.
