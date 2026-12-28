# Memory plugins

A memory plugin lets Solum keep its memory somewhere else, such as in a database or in another app's notes. You write where pages are stored. Solum adds proposals, approvals, undo, search and migration on top, the same for every memory.

**A plugin is a program.** Solum runs it with all the rights you have on this computer, so add only plugins you trust. Agents cannot add one.

## Make one

Copy [`examples/memory-plugin`](../examples/memory-plugin), a complete plugin in one short file. A plugin is a folder with two things:

1. `solum-memory.json` with an `id` (lowercase letters, digits and hyphens), a `name` and `main`, the JavaScript module to load.
2. That module. Its default export gets `{ dataDir }`, an empty folder in the workspace for this plugin alone, and returns a store.

| Method | What it does |
|---|---|
| `list()` | Returns the paths of all pages |
| `read(path)` | Returns the exact text of a page, or `null` |
| `write(path, content)` | Creates or replaces a page. It is stored when the call returns |
| `remove(path)` | Deletes a page, if it exists |
| `search(query, { limit })` | Optional. Returns `{ path, score, line?, excerpt? }`, best first. Without it, Solum reads and ranks the pages |
| `updatedAt(path)` | Optional. Returns an ISO date |

Several Solum processes can use a store at the same time, such as the app and an agent's connection. So read the data each time instead of keeping a copy in memory. A call that takes longer than 10 seconds counts as failed.

Paths look like `02-ltm/travel.md`. Pages under `01-xltm`, `02-ltm`, `03-mtm`, `04-stm` and `05-daily` belong to those layers, and all others count as wiki pages. The types are in [`plugin.ts`](../packages/core/src/memory/plugin.ts).

If your plugin works with data outside `dataDir`, read its own settings from a file in the plugin's folder.

## Check it

```sh
pnpm --filter @solum/core build
node packages/core/dist/memory/checkPlugin.js /path/to/your/plugin
```

This tries your store with an empty temporary folder as `dataDir` and lists what does not work the way Solum needs it. If your plugin writes somewhere else, point it at test data first.

## Use it

| Request | What it does |
|---|---|
| `POST /api/memory/plugins` with `{ "dirPath": "/path/to/your/plugin" }` | Adds it. Send it again after you change the main file, and restart agents that are connected |
| `POST /api/memory/switch` with `{ "kind": "custom:your-id" }` | Makes it the active memory |
| `POST /api/memory/migrate` with `{ "from": "memory-forest", "to": "custom:your-id" }` | Copies pages into it |
| `DELETE /api/memory/plugins/your-id` | Removes it from Solum. Its data stays |

Solum loads added plugins again when it starts. If one cannot be loaded, Solum says so in the memory status and writes nothing until it works again. It does not fall back to another memory by itself.
