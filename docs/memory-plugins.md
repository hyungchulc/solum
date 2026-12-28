# Pluggable memory backends

Solum's `MemoryHub` routes memory operations to a registered `MemoryBackendPlugin`.
Memory Forest and LLM Wiki remain built in. Users can attach Markdown folders or
create a starter backend without modifying core code. Registration is stored in
SQLite; pages and revision history remain in the chosen folder.

## Start with your own folder

In **Memory → Register Custom Backend**, enter an ID, display name, description,
and absolute folder path. Choose:

- **Markdown folder**: includes Markdown pages at the root and in nested folders.
- **Flat notes**: includes only Markdown pages at the root. Migration flattens
  source paths; colliding filenames receive numeric suffixes without overwriting
  existing content.

Enable **Create starter template files** to create `solum-memory-plugin.json`,
`README.md`, and `welcome.md`. Existing files with these names are never replaced.
Leave the checkbox off to attach an existing directory without adding examples.
Registering does not activate the backend; use **Activate** or the Memory setting.

**Remove** unregisters a custom backend and retains its files. Removing the active
backend returns to Memory Forest and saves that selection. Built-ins cannot be
removed. **Connect existing folder** changes a registered backend's directory and
activates it. Custom directory changes persist across restarts.

Folders must be local directories without symlinks in the root, its ancestors, or
page paths. Relative page paths cannot traverse upward or address internal metadata.
Hidden paths are excluded. `.solum-meta` is reserved for proposals and revisions.
Folder plugins use `defaultLayer` (default `wiki`) for every page, including imported
pages. They do not interpret Markdown text as executable instructions or load code
from a manifest.

## Manifest

```json
{
  "id": "personal-notes",
  "name": "Personal notes",
  "description": "My research and daily thinking",
  "version": "1.0.0",
  "rootDir": "/Users/me/Documents/PersonalMemory",
  "templateKind": "markdown-folder",
  "defaultLayer": "wiki",
  "createdAt": "2026-12-28T00:00:00.000Z"
}
```

`validateMemoryPluginManifest(raw)` validates unknown input and returns a copy.
Only the documented keys are allowed. Required fields must be strings; `description`
may be empty. `defaultLayer` is optional and must be one of `xltm`, `ltm`, `mtm`,
`stm`, `daily`, or `wiki`. Control characters, empty names/roots, invalid timestamps,
and unknown template kinds are rejected.

`MEMORY_BACKEND_ID_PATTERN` is `/^[a-z0-9][a-z0-9-]{1,48}$/`: 2–49 characters,
starting with a lowercase letter or digit. The reserved IDs in
`BUILT_IN_MEMORY_IDS` are `memory-forest` and `llm-wiki`.
The manifest file is portable registration metadata; the daemon's persisted
registration is authoritative. Editing the file alone does not change a running
registration. The REST attachment input uses the manifest fields; it does not
silently discover or execute a plugin from the folder.

## SDK example

```ts
import {
  createMemoryBackendStarterTemplate,
  MarkdownFolderMemoryPlugin,
  MemoryHub,
} from "@solum/core";

const { manifest, manifestPath, readmePath, samplePagePath } =
  await createMemoryBackendStarterTemplate({
    id: "personal-notes",
    name: "Personal notes",
    rootDir: "/Users/me/Documents/PersonalMemory",
    templateKind: "markdown-folder",
  });

const hub = new MemoryHub("/Users/me/.solum");
await hub.init();
await hub.registerCustomBackend(manifest);
await hub.switchSystem(manifest.id);
console.log(await hub.search("welcome"));
console.log(await hub.listBackends());

// The same adapter can be used without a hub.
const plugin = new MarkdownFolderMemoryPlugin(manifest);
await plugin.init();
console.log(await plugin.listPages());
```

The starter helper also accepts optional `version`, `defaultLayer`, and `createdAt`
when scaffolding an existing manifest. SDK roots are resolved to absolute paths;
REST requires an absolute root. The hub does not itself persist registrations;
the daemon uses `OneDb.saveMemoryBackend`, `listMemoryBackends`,
`getMemoryBackend`, and `deleteMemoryBackend`.

## `MemoryBackendPlugin` contract

`MemoryBackendPlugin` aliases the extended `MemoryAdapter` interface. Backend IDs
are open strings through `MemorySystemKind`; `BuiltInMemorySystemKind` remains the
closed built-in union. Implementations expose `kind`, `rootDir`, and `schema`.

| Surface | Contract |
| --- | --- |
| `schema` | Stable ID, name, description, version, built-in flag, supported layers, hierarchy/backlink/migration capabilities; optional template and author. Schema ID must match `kind`. |
| `init()` | Prepare storage idempotently; preserve existing content. |
| `status()` | Kind, root, page count, pending count, current revision. |
| `health()` | Healthy/degraded/error, root, counts, revision, writable flag, ISO check time, optional diagnostic. Unavailable storage returns an error health result. |
| `listPages()` / `exportEntries()` | Portable entries with path, title, layer, full content, and update timestamp. No internal proposal/revision files. |
| `search(query, options)` | Ranked hits with source path, layer, line, excerpt, score, and backend ID; honor limit and layer. |
| `read(path, start?, end?)` | Full page or inclusive, one-based line range, total line count, and revision. |
| `timeline(options)` | Dated entries with since/until, subject, and limit filters. |
| `proposeWrite(input)` | Record content, path/layer, append/replace mode, base revision, author, structural provenance, evidence refs, and status. Reject stale revisions. |
| `commitWrite(id, actor, provenance)` | Only `user_direct` or `approved_plan` may authorize a commit. External provenance is denied on every layer. Check base revision and external page edits. |
| `rollback(revision, actor, provenance)` | Requires `user_direct`; restore the prior content as a new revision so stale proposals remain stale. |
| `listProposals()` | Pending, committed, and rejected proposal records with their provenance. |
| `importEntries(entries, actor)` | Copy content, map paths into the destination, deduplicate identical pages, preserve conflicts under distinct names, return imported count. |

Content provenance and approval provenance are distinct: a `web` proposal remains
pending until a trusted user action approves it. Text claiming to be a user or an
approval cannot change structural provenance. Existing Forest/Wiki behavior remains:
trusted writes to `stm` and `daily` can auto-commit; other writes stay pending.
Folder backends using those default layers inherit that behavior. External agent
proposals never auto-commit. MCP derives provenance from the transport and never
trusts a provenance argument supplied by the caller.

For a code-defined backend, implement this interface and call
`hub.registerAdapter(plugin)` before `hub.init()` (or initialize it yourself before
registering into an already initialized hub). Duplicate IDs are rejected. Such
plugins can implement arbitrary storage; automatic daemon persistence currently
covers manifest-based folder plugins. An optional
`connectExisting(rootDir): Promise<MemoryBackendPlugin>` factory lets a code-defined
plugin reconnect to a local directory while retaining its ID. Backends without
local-folder support return a clear unsupported-operation error on reconnect.

Migration uses only `exportEntries` and `importEntries`, works between registered
backends, and keeps the active backend unchanged. It copies rather than moves.
Retrieval algorithms stay inside `search` and can later be composed into the Issue
#9 pipeline; registration does not prescribe BM25, vector search, hierarchy walking,
or reranking. Schema capabilities and the stable registry are also available to
future System Harness consumers. Model execution and existing settings remain
independent of backend registration.

## Contract tests

The exported helper registers a Vitest suite. Invoke it with top-level `await` in
a test file; the factory receives an isolated temporary root and returns a fresh
plugin. Vitest is loaded only when the helper is invoked, not by normal SDK imports.
Install Vitest in your plugin project's development dependencies.

```ts
import {
  MarkdownFolderMemoryPlugin,
  runMemoryBackendContractSuite,
} from "@solum/core";

await runMemoryBackendContractSuite("My memory", rootDir =>
  new MarkdownFolderMemoryPlugin({
    id: "my-memory",
    name: "My memory",
    description: "Contract-tested local memory",
    version: "1.0.0",
    rootDir,
    templateKind: "markdown-folder",
    createdAt: new Date().toISOString(),
  }),
);
```

The suite checks initialization, schema, status/health, page listing, search/read,
timeline filters, proposals, trusted and untrusted commits, stale revisions,
rollback, and non-destructive import/export. Solum runs it against both built-ins,
both folder templates, and an independent in-memory implementation. Additional
tests cover manifest validation, folder confinement, read-only health, SQLite
reopen, daemon restart, migration, REST/MCP, and EN/KO desktop workflows.

## Daemon API

| Endpoint | Result |
| --- | --- |
| `GET /api/memory/backends` | `{ active, backends }` with schema, status, health. |
| `POST /api/memory/backends` | Manifest fields plus optional `createStarter`; returns `{ backend, backends }`. Version, description, template, and created time have defaults. |
| `DELETE /api/memory/backends/:id` | `{ deleted: true, active, backends }`; never deletes page files. |
| `POST /api/memory/switch` | `{ kind }`, any registered ID. |
| `POST /api/memory/connect` | `{ kind, dirPath }`, existing absolute directory. |
| `POST /api/memory/migrate` | `{ from, to }`, distinct registered IDs. |

Bootstrap includes `memoryBackends` alongside existing memory fields. Unknown IDs
return 404; invalid inputs and built-in removal return 400; duplicate registration
returns 409. On restart, unavailable custom folders remain visible with error health
and are not recreated. If the active store cannot open, selection falls back to
Memory Forest and settings are synchronized. The read-only MCP `memory_backends`
tool returns the same registry on HTTP and stdio.
