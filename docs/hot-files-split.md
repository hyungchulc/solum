# Splitting the hot manifests: locale catalogs and decision tables (#473 §1)

Design for the second half of #473 §1. `packages/core/src/index.ts` was split by #523 and the ownership contract plus the hot-file check by #557; what remains are the two groups `decision-tables` and `locale-catalogs` in [`AGENTS.md`](../AGENTS.md):

| Group | Files today |
| --- | --- |
| `decision-tables` | `packages/core/src/transfer/exportTables.ts`, `packages/core/src/sync/contents.ts`, `packages/core/src/removal/places.ts` |
| `locale-catalogs` | `apps/desktop/src/i18n/locales/en.ts`, `apps/desktop/src/i18n/locales/ko.ts`, `apps/desktop/src/i18n/locales/ja.ts` |

This document is the design only: it changes no code, no locale and no hot file. Every number below was measured on `origin/main` at `c5d76275` (2026-12-30 08:30 KST) with the commands in Appendix A. The full table-to-domain assignment we propose is in Appendix C.

## 1. What the measurements say

### 1.1 Size today

| File | Lines | Bytes | Entries |
| --- | ---: | ---: | --- |
| `apps/desktop/src/i18n/locales/en.ts` | 3,720 | 404,430 | 3,713 keys (one flat object, `as const`) |
| `apps/desktop/src/i18n/locales/ko.ts` | 3,721 | 457,988 | 3,713 keys, every English key, `satisfies Record<MessageKey, string>` |
| `apps/desktop/src/i18n/locales/ja.ts` | 3,721 | 495,844 | 3,713 keys, same |
| `packages/core/src/transfer/exportTables.ts` | 266 | 18,962 | `EXPORTED` 52 tables, `LEFT_TABLES` 40, `LEFT_SETTINGS` 14, `OTHER_SETTINGS` 3, `SETTINGS_TABLE` 1 |
| `packages/core/src/sync/contents.ts` | 328 | 22,144 | `SYNCED` 7 tables (sent/not column lists), `NOT_SYNCED` 86 tables, `TRIGGERS` 15 |
| `packages/core/src/removal/places.ts` | 305 | 21,230 | `PARTS` 5 `[PartKind, RegExp]` pairs; 6 more pattern constants (`OF_THE_SYSTEM`, `TEMPORARY`, `UNFINISHED_BACKUP`, `SYNCED_FILE`, `DATABASE_COPY`, `WITH_COMMANDS`); 14 `PlaceKind`, 6 `PartKind` |
| `packages/core/src/index.ts` (for reference: #523, already split) | 41 | 1,561 | 7 root files + 28 domain barrels |

### 1.2 Churn and conflict exposure (2026-12-29 UTC day)

Window: `2026-12-29T00:00Z` → `2026-12-30T00:00Z` (12-29 09:00 KST → 12-30 09:00 KST). **251 first-parent merges** landed on `origin/main`; **253 PRs** merged on GitHub in the same window.

| File | Merges touching it | PRs touching it | Pairs of those PRs open at the same time | Open PRs touching it now (of 33) | …of which `CONFLICTING` |
| --- | ---: | ---: | ---: | ---: | ---: |
| `locales/en.ts` | 72 | 73 | 597 | 22 | 20 |
| `locales/ko.ts` | 74 | 75 | 616 | 22 | 20 |
| `locales/ja.ts` | 73 | 74 | 605 | 22 | 20 |
| `transfer/exportTables.ts` | 24 | 24 | 62 | 7 | 7 |
| `sync/contents.ts` | 16 | 18 | 36 | 1 | 1 |
| `removal/places.ts` | 9 | 9 | 17 | 0 | 0 |
| `packages/core/src/index.ts` (reference) | 53 | 53 | 378 | 16 | 13 |

"Pairs open at the same time" counts PRs whose `createdAt→mergedAt` intervals overlap: every such pair is a branch that had to be rebased past the other's edit of the same file.

Where the edits land:

- **Locales** — 49 of the 72 merges that touched `en.ts` added keys: median **14 keys per merge** (mean 56, skewed by the glossary sweep #510 with 403 keys; max 403, min 1). Only 9 of those 49 appended at the end of the file; **40 inserted in the middle and 23 used more than one hunk** — the file is grouped by feature, so conflicts come from two PRs editing nearby feature blocks, not only from a shared tail.
- **`contents.ts`** — after its creation (#389, `6cfe4615`), **all 15 edits** were one- or two-line insertions into `SYNCED` / `NOT_SYNCED` (lines 31–86; the 15 hunk positions are all inside that block). The other 240 lines (the `SyncContents` class, triggers, diff) were never edited.
- **`exportTables.ts`** — 23 edits since its creation: **31 of 33 hunks** fall inside `EXPORTED`/`LEFT_SETTINGS`/`LEFT_TABLES` (lines 67–231); the other 2 are one-line import additions.
- **`places.ts`** — 8 edits since its creation: `PARTS` regexes (4 edits: passwords, upkeep, before_restore), `TEMPORARY` (2), and one edit that added the sync place to `findPlaces` (7 hunks, #389).
- **Coupled edits** — in the same window, **15 merges edited `exportTables.ts` and `contents.ts` together**, 3 edited all three decision tables, and 1 edited all three plus `oneDb.ts`. Adding one table is one PR touching 2–4 files.

The pattern is the same one #523 removed for exports: every feature edits the same list, at a position decided by the feature's place in the list, so any two simultaneous PRs meet there.

## 2. Invariants the split must keep

These are the tests that hold the contracts today. The split may not change what they assert (one line in `places.test.ts` has to follow a moved file, §6).

| Guard test | What it asserts | Effect of the split |
| --- | --- | --- |
| `packages/core/src/transfer/exportAll.test.ts:103` — *is every table and every column of the database* | every non-internal table in `sqlite_schema` is in `EXPORTED` ∪ `LEFT_TABLES` ∪ `{settings}`; every column of each `EXPORTED` table equals `decided(kept)` | unchanged; the split must keep `EXPORTED`/`LEFT_TABLES` as one aggregate per name |
| `exportAll.test.ts:122` — *is every row of the settings that is no setting* | every `settings` row is either a real setting or in `OTHER_SETTINGS` ∪ `LEFT_SETTINGS` | unchanged; the three settings sets stay exported with the same names |
| `packages/core/src/sync/contents.test.ts:9` — *has a decision about every table, and about every column of what is synced* | `Object.keys(SYNCED)` ∪ `NOT_SYNCED` = `Object.keys(EXPORTED)` ∪ `LEFT_TABLES` ∪ `{settings}` exactly; for each `SYNCED` table, the table's columns = `sent` ∪ `not` | unchanged; both aggregates must still be complete |
| `packages/core/src/removal/places.test.ts:391` — *holds for everything that writes a file* | scans every non-test `.ts` in `packages/core/src` and `packages/daemon/src`; the exact list of files that import fs writes / `mkdtemp` / `homedir` / `child_process` / CLI config names must match its hard-coded lists | **one line**: line 440 names `packages/core/src/removal/places.ts` as a `homedir` user; the file that keeps `thisComputer()` takes that slot. No new file may import fs writes |
| `places.test.ts` behavior tests (484-line file) | `findPlaces`, `planRemoval`, `trashCommand`, `appFolders`, `PARTS` classification | unchanged; all public names stay exported from `places.js` |
| `packages/core/src/exports.test.ts:11` — *names the files of the root here, and every domain by its own barrel* | root index lists only domain barrels; each barrel only its own folder's files, all existing | unchanged; `removal/index.ts` keeps `export * from "./places.js"` (the barrel), `transfer/index.ts` keeps `./exportAll.js`; no root line changes |
| `apps/desktop/src/i18n/i18n.test.ts:9` — *has exactly the English keys, non-empty translations and matching placeholders in %s* | key parity across `en`/`ko`/`ja`, non-empty values, placeholder parity | unchanged; also line 22 (`delete dictionary.Settings`) needs `ko` to stay a plain mutable object at run time — a spread object is |
| `apps/desktop/src/i18n/terminology.test.ts:45` — *does not introduce untranslated values or inconsistent core nouns in %s* | English-identical list, core-noun rules, `termContext`/`termDebt` keys | unchanged (`terminologyExceptions.ts` imports the `MessageKey` type only) |
| `apps/desktop/src/help.test.tsx:12` | imports `en` from `./i18n/locales/en` | unchanged if the specifier `./locales/en` stays valid |
| `scripts/hot-files.test.mjs` | every pattern matches a tracked file; `AGENTS.md` names every path; matcher fixtures use the flat file paths (lines 52–59, 97) | patterns and fixtures updated in the split PR itself (AGENTS.md §4) |
| `scripts/merge-queue.test.mjs:29` | fixture PR #9 touches `packages/core/src/sync/contents.ts` → `hot decision-tables` | unchanged while `contents.ts` remains the barrel (and it stays matched either way) |

The break that started #473 is the reason these tests matter: #380 added the `trash.imported` column and #389's `contents.ts` did not record it — each PR green, `main` red, and four lanes wrote the same repair. The guard lives at the aggregate, so the split can move entries as long as the aggregate at the barrel is untouched.

## 3. Decision tables

### 3.1 Shape: the barrel keeps the path and the exports; one fragment file per domain

Every importer and guard test imports `./exportTables.js`, `./contents.js`, `./places.js` (`exportAll.ts:23`, `folderSync.ts:12`, `folder.ts:8`, `removal/index.ts:2`, and the tests). Under `moduleResolution: "NodeNext"` (the core tsconfig), `./contents.js` does **not** resolve to `contents/index.ts`; only `./contents/index.js` would. So each module keeps:

- its existing `.ts` file at the same path, reduced to a **thin barrel** (imports the fragments, assembles the aggregates, re-exports the same names);
- a sibling folder `x/` with the fragments.

Adding a table becomes one entry in one small domain file (plus the import line in the barrel only when a domain is new).

### 3.2 `transfer/exportTables.ts`

Current exports (all stay, same names): `Row`, `FileOf`, `EXPORTED`, `SETTINGS_TABLE`, `OTHER_SETTINGS`, `LEFT_SETTINGS`, `LEFT_TABLES`, `isInternal`, `decided`, `exported`, `wanted`.

```
packages/core/src/transfer/exportTables.ts            thin barrel (≈25 lines)
packages/core/src/transfer/exportTables/kept.ts       Row, FileOf, Kept; words, camel, parsed, originOf, auditTarget, accountOf
packages/core/src/transfer/exportTables/apply.ts      decided, exportedFrom(tables, table, row, file), wantedFrom(tables, table, columns)
packages/core/src/transfer/exportTables/settings.ts   SETTINGS_TABLE, OTHER_SETTINGS, LEFT_SETTINGS
packages/core/src/transfer/exportTables/<domain>.ts   14 files (table below)
```

Each domain fragment exports its own slice of both lists:

```ts
// exportTables/records.ts
import type { Kept } from "./kept.js";
const tables: Record<string, Kept> = { records: {...}, record_links: {...}, /* … */ };
const left = ["search_docs", "search_index", "search_pending", /* … */] as const;
export const exported = tables;
export const leftTables = left;
export { tables };   // for the converters below
```

The three self-referencing converters stay inside their fragment: `record_changes.before`, `trash.record/attachments/changes` and `attachments.relative_path` call `exported("records" | "attachments" | "record_changes", row, file)`. In `records.ts` they call a local `exportedRow(table, row, file) = exportedFrom(tables, table, row, file)` — no import back to the barrel, so no import cycle. The barrel's `exported(table, row, file)` and `wanted(table, columns)` wrap the same functions with the full `EXPORTED`:

```ts
// exportTables.ts (barrel)
import { records } from "./exportTables/records.js"; /* … 13 more … */
export const EXPORTED: Record<string, Kept> = { ...records.exported, ...chats.exported, ... };   // same key order as today
export const LEFT_TABLES: ReadonlySet<string> = new Set([...records.leftTables, ...]);
export const exported = (table: string, row: Row, file: FileOf) => exportedFrom(EXPORTED, table, row, file);
export const wanted = (table: string, columns: readonly string[]) => wantedFrom(EXPORTED, table, columns);
```

`Object.entries(EXPORTED)` order is kept as it is (the manifest file list is sorted by the test, but the order is free to preserve; §5.4 compares it).

Proposed fragments (full names in Appendix C; sums are 52 exported and 40 left):

| Fragment | `EXPORTED` | `LEFT_TABLES` | What it holds |
| --- | ---: | ---: | --- |
| `records.ts` | 12 | 9 | records, links, bookmarks, attachments, history, trash, imported_notes, dashboards, saved views/searches, search index, capture compaction, scrub |
| `chats.ts` | 5 | 0 | conversations, turns, chat_queue, recordings, answer_feedback |
| `profiles.ts` | 3 | 0 | harness_versions, project_profiles, project_profile_folders |
| `scheduler.ts` | 4 | 5 | jobs/runs/pipelines/run steps; cursors, open runs, task admissions and routing audit |
| `models.ts` | 2 | 5 | model_usage, sent_requests; model_limits, CLI permission presets/consents/audit/probes |
| `security.ts` | 1 | 3 | security_audit; permission_grants, permission_audit, agent_asks |
| `connections.ts` | 5 | 7 | channels, MCP servers, calendars; messages/sent, calendar_files, connector accounts/services, picked Drive files, connection grants |
| `extensions.ts` | 2 | 1 | extensions, skill_files; extension_places |
| `appPlugins.ts` | 2 | 0 | app_plugins, app_plugin_storage |
| `inbox.ts` | 5 | 0 | inbox_agents/tasks/claims/notes, devices |
| `sync.ts` | 1 | 4 | sync_conflicts; sync_items/changed/devices/links |
| `settings.ts` | 0 | 1 | workspace_layouts (in `settings.ts` with the settings sets) |
| `memory.ts` | 0 | 4 | memory_vectors, forest read grants/prompts, forest proposals |
| `team.ts` | 10 | 1 | team_people … team_log_given; team_checks |

`settings` rows (`LEFT_SETTINGS`, 14 entries) and the three set constants stay in one small `settings.ts` (they changed 2 times in the window — #132, #509 — and their comments explain each row).

### 3.3 `sync/contents.ts`

Current exports: `SyncKind`, `SyncDoc`, `SYNCED`, `NOT_SYNCED`, `SyncContents`, `hashOf`, `isExcluded`, `differences`, `Difference`. (Note `sync/index.ts` does not re-export `contents.js`; only `folderSync.ts` and `folder.ts` import it.)

```
packages/core/src/sync/contents.ts            thin barrel (≈25 lines), same exports
packages/core/src/sync/contents/synced.ts     SYNCED and NOT_SYNCED, assembled from the fragments below
packages/core/src/sync/contents/records.ts    synced: records, bookmarks, record_links, trash, trash_links   notSynced: 17 names
packages/core/src/sync/contents/chats.ts      synced: conversations, conversation_turns                        notSynced: answer_feedback, chat_queue, recordings
packages/core/src/sync/contents/<domain>.ts   12 more fragments with a `notSynced` array (Appendix C)
packages/core/src/sync/contents/engine.ts     SCHEMA, TRIGGERS, SyncContents class, pathUp/byAge/turn helpers (imports SYNCED from ./synced.js)
packages/core/src/sync/contents/diff.ts       RECORD/TURN/CHAT column lists, hashOf, isExcluded, differences
```

`SYNCED` stays one object of `{ sent, not? }` (the guard test compares its keys against `EXPORTED`); fragments export `synced: Record<string, { sent: string; not?: string }>` and `notSynced: readonly string[]`, and `synced.ts` does:

```ts
export const SYNCED = { ...records.synced, ...chats.synced };
export const NOT_SYNCED: ReadonlySet<string> = new Set([
  ...records.notSynced, ...chats.notSynced, ...connections.notSynced, /* … */
]);
```

Every table is decided in exactly one place: either `exported`/`synced` in its domain fragment or `leftTables`/`notSynced` in the same fragment (a table that is exported but not synced appears in both lists of the same file — e.g. `dashboards` is in `records.ts` exported and `records.ts` notSynced). A new table then is a single-line edit in one file of `transfer/exportTables/` and one in `sync/contents/`, or in `LEFT_TABLES` and `NOT_SYNCED` of the same two files — never a line in a 300-line list shared with 12 other domains.

Fragment sizes (Appendix C): `records` 17 notSynced, `connections` 12, `team` 11, `scheduler` 9, `models` 7, `inbox` 5, `sync` 5, `memory` 4, `security` 4, `chats` 3, `profiles` 3, `extensions` 3, `appPlugins` 2, `settings` 1 (86 total).

### 3.4 `removal/places.ts`

Current exports: `APP_NAMES`, `PartKind`, `PlaceKind`, `Place`, `PlaceList`, `Computer`, `thisComputer`, `appFolders`, `findPlaces`, `RemovalStep`, `trashCommand`, `planRemoval`.

Here the decision is not a per-table list but the rules that say what counts as Solum's in a folder — and they are exactly the lines that changed 8 times in the window:

```
packages/core/src/removal/places.ts            thin barrel (unchanged exports)
packages/core/src/removal/places/types.ts      PartKind, PlaceKind, Place, PlaceList, Computer, RemovalStep, APP_NAMES
packages/core/src/removal/places/computer.ts   thisComputer (the only homedir() caller)
packages/core/src/removal/places/patterns.ts   PARTS, OF_THE_SYSTEM, TEMPORARY, UNFINISHED_BACKUP, SYNCED_FILE, DATABASE_COPY, WITH_COMMANDS
packages/core/src/removal/places/find.ts       appFolders, workspacePlace, backupPlaces, findPlaces, clashes/workspaceIn/whose/place/helpers
packages/core/src/removal/places/plan.ts       UNSAFE, trashCommand, planRemoval
```

- `patterns.ts` is the contract file (the pattern for a new workspace file, temporary folder or sync file name lands there, in one regex next to its neighbours).
- `find.ts` reads `patterns.ts`; `plan.ts` is untouched by new places.
- `places.test.ts:440` must name `packages/core/src/removal/places/computer.ts` instead of `packages/core/src/removal/places.ts`; no other test line changes.
- This file has the lowest churn (9 merges, 17 open-PR pairs) and could be split last or alone; we recommend the same PR as the other two tables because 15/24 merges touch two tables and the three share one hot group and one owner.

### 3.5 Registry, AGENTS.md and docs in the split PR

`scripts/hot-files.mjs` `decision-tables.paths` become:

```js
"packages/core/src/transfer/exportTables.ts", "packages/core/src/transfer/exportTables/*.ts",
"packages/core/src/sync/contents.ts", "packages/core/src/sync/contents/*.ts",
"packages/core/src/removal/places.ts", "packages/core/src/removal/places/*.ts",
```

The barrel stays listed (it is a shared line per fragment), and the folder glob catches a new fragment. `scripts/hot-files.test.mjs` fixtures (lines 52–59: `"packages/core/src/sync/contents.ts"` still matches the barrel, add one folder path e.g. `contents/records.ts`; line 97: locale path → `locales/en/settings.ts`). `AGENTS.md` lines 28 and 30 must contain every new path string (`scripts/hot-files.test.mjs` asserts `agents.includes(pattern)`). Update the prose that names the old files: `docs/sync.md:16`, `docs/notes-import-export.md:107`, `docs/i18n.md:7`, and the comments at `exportAll.test.ts:107,135` and `settings/layoutStore.ts:15-16` (§4 of AGENTS.md asks for the same PR).

## 4. Locale catalogs

### 4.1 Why sections by call site, and what it buys

The keys are English sentences with no namespace (`"Sync now"`, `"Close"`, `"Agreed"`); the file order is "where the feature was added". Nothing in a key says which view uses it, so the section is decided by **where the key is used**: the source file with the most occurrences of the key literal in `apps/desktop/src`, `packages/core/src`, `packages/daemon/src` (tests excluded) decides the section through a fixed rule list on the file name/path. Keys used by `packages/core/src/texts.ts` (697 keys, the texts solumd and core show) go to `core.ts`; the 51 keys whose literal appears in no non-test source file (configuration-style texts, composed labels) go to `misc.ts`.

What a split would have saved in the window: of the 49 key-adding merges, the keys of a merge fall into a **median of 3 sections** (mean 4.9, max 17 — the glossary sweep; 11 merges touch exactly one section, 20 touch at most two). Every one of today's 74 locale-touching merges edits the same single file. With sections, an ordinary feature PR edits 1–3 files of ~60–270 lines per locale instead of a 3,720-line object, and two feature PRs only meet when they edit the same section.

### 4.2 Layout and type wiring

```
apps/desktop/src/i18n/locales/
  en/index.ts          barrel: imports 19 sections, exports `en`, `enParts`, `MessageKey`
  en/<section>.ts      19 files
  ko/index.ts          barrel: exports `ko`, `koParts`
  ko/<section>.ts      19 files
  ja/index.ts          barrel: exports `ja`, `jaParts`
  ja/<section>.ts      19 files
  locales.test.ts      new guard test (§4.4)
```

`locales/en.ts`, `ko.ts` and `ja.ts` are deleted. All import specifiers stay as they are (`./locales/en`, `./locales/ko`, `./locales/ja`, `./locales/en` for types) because `apps/desktop` compiles with `moduleResolution: "Bundler"` (`apps/desktop/tsconfig.json`) and Vite resolves a directory `index.ts`; only five files import the catalogs (`i18n/index.ts:4-6`, `i18n.test.ts:3-4`, `terminology.test.ts:2-4`, `terminologyExceptions.ts:4`, `help.test.tsx:12`) and none of them changes. (Checked in a scratch project with this repo's `tsc` in Bundler mode: `import … from './locales/en'` resolves to `locales/en/index.ts` and `delete ko.Settings` compiles.)

```ts
// locales/en/settings.ts
export const settings = { "Settings": "Settings", /* … */ } as const

// locales/en/index.ts
import { settings } from './settings'
/* … 18 more … */
export const enParts = { settings, /* … */ } as const
export const en = { ...settings, /* … */ } as const
export type MessageKey = keyof typeof en

// locales/ko/settings.ts
import type { settings as enSettings } from '../en/settings'
export const settings = { "Settings": "설정", /* … */ } satisfies Record<keyof typeof enSettings, string>

// locales/ko/index.ts
import type { MessageKey } from '../en'
import { settings } from './settings'
/* … 18 more … */
export const koParts = { settings, /* … */ } as const
export const ko = { ...settings, /* … */ } satisfies Record<MessageKey, string>
```

What the types enforce (verified in the same scratch project with the repo's `tsc`):

- a missing or extra key in a `ko`/`ja` section fails typecheck twice — in the section (`satisfies Record<keyof typeof enSection, string>`: TS1360 missing, TS2353 extra) and at the barrel (`satisfies Record<MessageKey, string>`);
- a forgotten section in a locale barrel fails at the barrel (missing keys) and for `en` at every `t(...)` that uses its keys (`MessageKey` is `keyof typeof en`);
- a new key in an `en` section is required in the same section of `ko` and `ja` by the next `pnpm typecheck`.

What the types do **not** catch: a key defined in two sections of the same locale — the spread keeps the last and typecheck is happy. That is the job of the new runtime guard (§4.4).

The shape of `ko` as a value is the same plain mutable object as today (a spread), so `i18n.test.ts:17-24` still deletes a property to test the English fallback. `terminology.test.ts` and `i18n.test.ts` read `en`, `ko`, `ja` from the barrels without any change.

### 4.3 The 19 sections

Counted by the primary call-site rule above (key count = lines per locale file). Sum 3,713.

| Section | Keys | Main call sites (primary file or folder) |
| --- | ---: | --- |
| `core` | 764 | `packages/core/src/texts.ts` (697: PICK/RUN/STEP/GATE/LOCAL/DASHBOARD/NOTE/ERROR texts) + other core messages (67) |
| `connections` | 274 | ConnectionsView, McpServers, ChannelCard, CalendarAccounts, Captions, MeetingsView, MeetingSummary |
| `settings` | 262 | SettingsModal, shortcuts.ts, ShortcutRecorder |
| `models` | 258 | LocalModels, UsageView, CompactUsage, BenchmarkHistory, EvalHistory, modelChoice, limits, LearnConsent |
| `security` | 242 | PermissionCenter, SecurityView, PrivacyOverview, PrivateModeTry, AgentAsks, SentView |
| `extensions` | 208 | Extensions, Skills, AppPlugins, RepriseImport |
| `common` | 205 | App.tsx, HomeView, ViewBar, CommandPalette, Tips, NoticeCenter, OfflineNotice, Markdown, theme, api |
| `daemon` | 193 | `packages/daemon/src` (doctor.ts, app.ts, server.ts, …) |
| `memory` | 171 | MemoryView, MemoryPages, MemoryTimeline, ForestPanel, RegisteredMemoryCatalog |
| `inbox` | 171 | AgentInbox, PairedDevices, QuickCapture, NativeQuickCaptureWindow, RecordingBar, LiveActivity, Timeline, recorder |
| `scheduler` | 163 | SchedulerView, ScheduleForm, PipelineEditor, dueRuns, schedule.ts, rules.ts |
| `onedb` | 158 | OneDbView, Record*, SearchView, TrashView, BookmarkButton, Dashboard, charts, NotesEditor |
| `transfer` | 154 | ExportPanel, NoteTransfer, ChatImport |
| `onboarding` | 118 | OnboardingModal, HelpWindow, help.ts, ReportProblem, PackagedConnectionUnavailable |
| `backup` | 92 | BackupPanel, BackupEncryption, StoragePanel, DoctorPanel |
| `chat` | 80 | ConversationList, ChatTools, TurnHelp, RulesUsed, RulesView |
| `misc` | 73 | 51 keys with no literal call site + terminologyExceptions (14) + ui.tsx and helpers |
| `removal` | 65 | RemovalPanel |
| `sync` | 62 | SyncPanel |

The largest section, `core`, is the one place where a second split would pay if it ever becomes hot: `ERROR_TEXTS` alone is ~660 keys of `texts.ts` and can later be split by domain (`core/errors.ts` + `core/runs.ts`), independently of the rest.

### 4.4 New guard: `apps/desktop/src/i18n/locales/locales.test.ts`

```ts
const locales = { en: enParts, ko: koParts, ja: jaParts }
```

1. **Same sections everywhere** — `Object.keys(koParts).sort()` and `Object.keys(jaParts).sort()` equal `Object.keys(enParts).sort()`; every part is non-empty.
2. **No key twice in a locale, nothing lost** — for each locale: `keys = Object.values(parts).flatMap(p => Object.keys(p))`; `new Set(keys).size === keys.length`; `keys.length === Object.keys(merged).length` (a duplicate would make the spread smaller than the sum).
3. **Same keys per section** — for each section, `Object.keys(koSection).sort()` equals `Object.keys(enSection).sort()` (and `ja`). A key duplicated across two sections of `ko` fails here (one of the two sections then holds a key that `en` does not have in that section) and in point 2 for `en`; the test names the section file.
4. **Every key used by the app is in the catalog** — unchanged in `i18n.test.ts:9` (key parity, non-empty, placeholders) and `terminology.test.ts:45`; those tests stay on the merged `en`/`ko`/`ja` and are not edited.

`MessageKey` and the catalogs stay exactly as they are for callers; the only new runtime code is this test.

### 4.5 Adding a string after the split

1. Add the English text to `locales/en/<section>.ts`, the translations to `locales/ko/<section>.ts` and `locales/ja/<section>.ts` (typecheck names the missing key).
2. Pick the section where the feature's strings already live; a helper shipped with the split PR, `node scripts/locale-section.mjs "<English key>"`, scans the working tree for the literal and prints the section by the same rule (§4.1). It is advisory like `hot-files.mjs`.
3. The PR touches 1–3 section files per locale instead of the three whole catalogs.

## 5. Migration plan: from #385 to a split in 1–2 hours

### 5.1 Order: after #385, by its owner

`AGENTS.md` gives the two groups to "one owner per milestone named on the issue — #385's lane while #385 is open". #385 (`aria/milestone7-integrated-continuous-assistant`, draft, `MERGEABLE` at 08:30 KST on 12-30) is the milestone branch and will edit the locale catalogs and decision tables itself.

- **Split before #385** would delete files that #385 is built on: every key and table #385 adds would land against deleted paths and someone would have to place hundreds of lines by hand. Not proposed.
- **Split after #385** is a mechanical transform of the files as they are when #385 lands. Its branches are prepared beforehand, but their generated content is re-derived from `origin/main` at merge time (§5.3).

So: the split PRs carry a `claim: <branch> / #473` comment on #473 (and a note on #385) naming the #385 lane as owner/reviewer, are approved by that lane, and post `release:` after merge. If #385 is abandoned, the same runbook is triggered by the owner's agreement on #473.

> **Update after the merge (12-30):** #385 merged at `8a4efe1b` (12-29 23:41 UTC). The `#385's lane while #385 is
> open` placeholder quoted above is gone from `AGENTS.md` and `scripts/hot-files.mjs` (#473 owner-cleanup slice):
> those groups name no lane until an issue names one, and `node scripts/hot-files.mjs --open` shows the open PRs
> already touching each group.

### 5.2 PR sequence

0. **This doc** — `docs/hot-files-split.md` only; no hot file.
1. **PR A — decision tables** (one PR for all three). One group, one owner, 15 of 24 table merges touched two of the files, and `hot-files.mjs`/`AGENTS.md` take one edit. Contents:
   - `transfer/exportTables/` 14 fragments + `kept.ts`/`apply.ts`/`settings.ts`, barrel `exportTables.ts`;
   - `sync/contents/` fragments + `synced.ts`/`engine.ts`/`diff.ts`, barrel `contents.ts`;
   - `removal/places/` `types.ts`/`computer.ts`/`patterns.ts`/`find.ts`/`plan.ts`, barrel `places.ts`;
   - `places.test.ts:440` one path; `hot-files.mjs` patterns and `hot-files.test.mjs` fixtures; `AGENTS.md` row; docs/comments named in §3.5.
   - No new test: the three existing invariant tests are the guard and must pass unchanged (§2).
   - The entry moves are mechanical: a one-off generator reads each file's entry blocks (`  name: {...},` or `  name: { … },` including leading comment lines) and writes them to the domain fragments by the Appendix C map; reassembling the fragments and diffing against the original text (modulo the wrapper) proves nothing was dropped. Whether the generator is kept in `scripts/` or only in the PR is the author's choice; PR B's generator should be kept (see PR B below).
2. **PR B — locale catalogs**. Contents:
   - `locales/{en,ko,ja}/<section>.ts` × 19, three `index.ts` barrels, delete the three flat files;
   - `locales/locales.test.ts` (§4.4);
   - `scripts/split-locales.mjs` — the generator: reads the three flat catalogs of the base commit, the rule list, and the primary-call-site index, then writes the section files in the original key order and prints the assignment table. Keeping it makes the split reproducible at any minute (#385's keys included) and auditable; `scripts/locale-section.mjs` (§4.5) uses the same rule;
   - `hot-files.mjs` patterns `apps/desktop/src/i18n/locales/*/*.ts`, `hot-files.test.mjs` fixtures, `AGENTS.md` row, `docs/i18n.md:7`;
   - `pnpm --filter @solum/desktop build`, `pnpm typecheck`, the i18n tests, and the equivalence check (§5.4).
3. **Optional PR C — ownership after the split** (process, can ride a later slice): in `AGENTS.md`, the `locale-catalogs` and `decision-tables` rows move from "one owner per milestone" to "the feature lane owns only the section/fragment it edits; the group's guard tests are the contract", and the `#385's lane` placeholder is removed when the milestone closes. Not required for #473's Done-when.

### 5.3 The 1–2 hour window after #385 lands

The key to a short window is that PR B's content is **generated, not hand-merged**: the committed section files are the generator's output for one base, and when `main` moves (normally ~10 merges an hour), the branch is not rebased with conflict resolution — the generator is re-run on the new `origin/main` and only the small hand-written parts (barrels' section list, tests, registry, docs) are carried over unchanged.

Alongside the #385 work, before T-0:

- PR A and PR B branches exist, reviewed up to the commit before the rebase; the generator is deterministic and has a `--check` that re-runs it on the base and prints a diff-free result.
- A reviewer who will give a FINAL on the exact head is lined up (same account as the author is fine under the review-flow rules; the observer queue is only advisory).
- An issue comment on #473 and #385: *"the locale/decision-table split lands within ~2 h after #385 merges; hold edits to the six hot files until `release:` is posted."* During the window, PRs that need to touch those files wait for the rebase; PRs that do not touch them are unaffected and land as usual.

When #385 merges at `M` (main sha):

| Minutes | Step |
| --- | --- |
| 0–10 | `git fetch origin`; regenerate on `origin/main` (`node scripts/split-locales.mjs`; re-run PR A's generator for the table files if #385 changed them); rebuild the branch on `M`. `node --test scripts/*.test.mjs`. |
| 10–25 | Local gates: `pnpm --filter @solum/core build && pnpm --filter @solum/daemon build && pnpm -r typecheck`; the four core guard tests (`contents`, `exportAll`, `places`, `exports` — 4 files, 47 tests, ~4.5 s locally); the desktop i18n set (`src/i18n`, `src/help.test.tsx` — 5 files, 62 tests, ~8.4 s locally); the script tests (55 tests, ~7.5 s after the two builds); the equivalence dump of §5.4. |
| 25–40 | Push both branches (or PR A then PR B, back to back), open PRs with `Part of #473` and `## Hot files` lines (`decision-tables` / `locale-catalogs`: owner named the #385 lane that agreed; guard test path), request exact-head review. |
| 40–90 | CI required green on the exact head; `git merge-tree --write-tree origin/main <head>` clean; no open HOLD (`hold` label and review comments checked directly); `gh pr merge --squash --match-head-commit <sha>`. If `main` moved between CI and merge, re-run the generator on the new tip, push, and re-verify the exact head (CI again). |
| after | Post `release:` on #473 with the merge sha and the two-line "how to rebase your open PR" note (§5.5). |

If `main` gets no other locale/table edits during the window, both PRs land in one pass. If a PR that must touch the files lands in the middle (a hot-file edit would be by the same owner), the generator picks it up on the next run.

### 5.4 Equivalence checks (must be run before push)

- Decision tables: before the change, dump `{ EXPORTED: Object.keys(EXPORTED), LEFT_TABLES: [...LEFT_TABLES], LEFT_SETTINGS: [...LEFT_SETTINGS], OTHER_SETTINGS: [...OTHER_SETTINGS], SYNCED, NOT_SYNCED: [...NOT_SYNCED] }` to JSON; after the change, the same dump must be identical, order included. (The invariant tests compare sets; this also pins order and the `{ sent, not }` strings.)
- Locales: for each locale dump `JSON.stringify(Object.entries(catalog).sort(([a],[b]) => a < b ? -1 : 1))` and compare its SHA-256 before (the flat file) and after (the barrel); plus `Object.keys(en).length === 3713`. This catches any key lost or altered by the generator, beyond what `i18n.test.ts` checks (values, not only key sets).

### 5.5 What open PRs do when the split lands

Comment on #473, to be pasted by the owner:

> The locale catalogs and decision tables are split (`<sha>`). Rebase: move the keys your PR added in `locales/{en,ko,ja}.ts` into the matching `locales/<locale>/<section>.ts` (run `node scripts/locale-section.mjs "<your English key>"`), and move your one-line entries in `exportTables.ts` / `contents.ts` / `places.ts` into the matching `<domain>.ts` fragment. `node scripts/hot-files.mjs --body <pr-body>` and the i18n/core guard tests tell you what is missing.

The 22 open PRs that touch the locale files today (20 already `CONFLICTING`) will each need this rebase once; after it, their next rebase is among section files.

## 6. Checklist for the split PRs

- [ ] `exportAll.test.ts` unchanged; *is every table and every column of the database* and *is every row of the settings that is no setting* pass.
- [ ] `contents.test.ts` unchanged; *has a decision about every table, and about every column of what is synced* passes.
- [ ] `places.test.ts` — only line 440 changes (`…/removal/places.ts` → `…/removal/places/computer.ts`); *holds for everything that writes a file* passes; no new file imports fs writes.
- [ ] `exports.test.ts` unchanged; `removal/index.ts`, `transfer/index.ts` unchanged.
- [ ] `i18n.test.ts` unchanged (key parity, placeholders, `delete ko.Settings` fallback).
- [ ] `terminology.test.ts` unchanged; `terminologyExceptions.ts` untouched.
- [ ] `help.test.tsx` unchanged.
- [ ] `locales.test.ts` (new) passes: same sections, no duplicate key, same keys per section, no empty part.
- [ ] `node --test scripts/*.test.mjs` passes (55 tests; `hot-files.test.mjs` updated for the new paths).
- [ ] `node scripts/hot-files.mjs` on the branch lists the split group(s) with the new paths; `node scripts/hot-files.mjs --body <pr-body>` → `PR body check: ok`.
- [ ] `AGENTS.md` rows list every new pattern (the script test fails until it does).
- [ ] Equivalence dumps (§5.4) identical before/after.
- [ ] `pnpm -r typecheck`, `pnpm --filter @solum/core build`, `pnpm --filter @solum/daemon build`, `pnpm --filter @solum/desktop build` clean.
- [ ] PR body: `Part of #473` (not `Closes`), `## Hot files` line(s) with the owner who agreed and the guard test.

## 7. Alternatives considered

- **One keyed registry, one file per table** — 185 files instead of 28 fragments; the fragment files give the same property (a new table touches one small file) without a file per table.
- **Hash-sharded locale files** (key hash → N files) — perfectly even, no classification, but no reviewer can find a string and new keys go to a file by hash: rejected.
- **One locale file per view component** (~84 views) — ~250 small files per locale; 19 sections is the balance between locality and file count.
- **Splitting `core` (764 keys) now** — deferred; the split of `ERROR_TEXTS` by domain is the first follow-up if `core` starts showing up in conflicts.
- **Splitting before #385** — rejected (§5.1).

## 8. Out of scope

- No other hot file is split here: `db/oneDb.ts`, `models/providers.ts`, `daemon/src/app.ts`, `App.tsx`, `HomeView.tsx` keep their slices.
- #473 §2 (native merge queue) and the remaining §4 item (runner-switch concurrency group) are independent of this design.

## Appendix A — measurement commands (origin/main `c5d76275`, 2026-12-30 08:30 KST)

```sh
git log origin/main --first-parent --since=2026-12-29T00:00:00Z --until=2026-12-30T00:00:00Z --format=%H | wc -l          # 251 merges
for f in apps/desktop/src/i18n/locales/en.ts packages/core/src/transfer/exportTables.ts \
         packages/core/src/sync/contents.ts packages/core/src/removal/places.ts; do
  git log origin/main --first-parent --since=2026-12-29T00:00:00Z --until=2026-12-30T00:00:00Z --format=%H -- "$f" | wc -l
done                                                                          # 72 / 24 / 16 / 9
git show <merge> -U0 -- <file> | grep '^@@'                                    # hunk positions (§1.2)
gh pr list -R hyungchulc/solum --state merged --search "merged:>=2026-12-29T00:00:00Z" \
  --limit 400 --json number,createdAt,mergedAt,files                           # 253 PRs; overlap pairs §1.2
gh pr list -R hyungchulc/solum --state open --limit 100 --json number,mergeable,files      # 33 open; §1.2
```

Key counts: top-level `  "key": ` lines per catalog (3,713 each). `EXPORTED`/`SYNCED` entries: top-level `  name:` keys of the object; set sizes: string and constant items inside `new Set([ … ])`. Section counts (§4.3): for each key take the non-test source file (in `apps/desktop/src`, `packages/core/src`, `packages/daemon/src`) with most occurrences of the literal, map the file to a section by the rule list, `texts.ts` → `core`, no file → `misc`.

## Appendix B — the six files after the split at a glance

| Before | After |
| --- | --- |
| `locales/{en,ko,ja}.ts` (3,720 lines each) | `locales/{en,ko,ja}/index.ts` + 19 section files each (largest `core.ts` 764 keys, median 171) |
| `transfer/exportTables.ts` (266 lines) | barrel + `exportTables/{kept,apply,settings}.ts` + 14 domain fragments |
| `sync/contents.ts` (328 lines) | barrel + `contents/{synced,engine,diff}.ts` + 14 domain fragments |
| `removal/places.ts` (305 lines) | barrel + `places/{types,computer,patterns,find,plan}.ts` |

## Appendix C — proposed table → domain assignment

(Exported tables: `EXPORTED`; left: `LEFT_TABLES`; synced: `SYNCED`; notSynced: `NOT_SYNCED`. Totals: 52 / 40 / 7 / 86.)

- **records** — exported (12): records, record_links, bookmarks, attachments, record_changes, trash, trash_links, imported_notes, dashboards, saved_views, saved_searches, saved_search_hits · left (9): search_docs, search_index, search_pending, deleted_files, notices_seen, native_capture_policy, scrub_state, picture_compaction, picture_compaction_pending · synced (5): records, bookmarks, record_links, trash, trash_links · notSynced (17): settings, dashboards, saved_views, attachments, imported_notes, record_changes, saved_searches, saved_search_hits, notices_seen, deleted_files, picture_compaction, picture_compaction_pending, native_capture_policy, search_docs, search_index, search_pending, scrub_state
- **chats** — exported (5): conversations, conversation_turns, chat_queue, recordings, answer_feedback · synced (2): conversations, conversation_turns · notSynced (3): answer_feedback, chat_queue, recordings
- **profiles** — exported (3): harness_versions, project_profiles, project_profile_folders · notSynced (3): project_profiles, project_profile_folders, harness_versions
- **scheduler** — exported (4): scheduler_jobs, scheduler_runs, scheduler_pipelines, scheduler_run_steps · left (5): scheduler_cursors, scheduler_seen_memory, scheduler_open_runs, task_admissions, task_routing_audit · notSynced (9): scheduler_jobs, scheduler_runs, scheduler_pipelines, scheduler_run_steps, scheduler_open_runs, scheduler_cursors, scheduler_seen_memory, task_routing_audit, task_admissions
- **models** — exported (2): model_usage, sent_requests · left (5): model_limits, cli_permission_presets, cli_bypass_consents, cli_bypass_audit, cli_permission_probes · notSynced (7): model_usage, model_limits, sent_requests, cli_permission_presets, cli_bypass_consents, cli_bypass_audit, cli_permission_probes
- **security** — exported (1): security_audit · left (3): permission_grants, permission_audit, agent_asks · notSynced (4): security_audit, permission_grants, permission_audit, agent_asks
- **connections** — exported (5): channel_connections, mcp_servers, calendar_accounts, calendars, calendar_events · left (7): channel_messages, channel_sent, calendar_files, connector_accounts, connector_services, drive_picked_files, connection_grants · notSynced (12): channel_connections, channel_messages, channel_sent, mcp_servers, connector_accounts, connector_services, drive_picked_files, connection_grants, calendar_accounts, calendars, calendar_events, calendar_files
- **extensions** — exported (2): extensions, skill_files · left (1): extension_places · notSynced (3): extensions, extension_places, skill_files
- **appPlugins** — exported (2): app_plugins, app_plugin_storage · notSynced (2): app_plugins, app_plugin_storage
- **inbox** — exported (5): inbox_agents, inbox_tasks, inbox_claims, inbox_notes, devices · notSynced (5): inbox_agents, inbox_tasks, inbox_claims, inbox_notes, devices
- **sync** — exported (1): sync_conflicts · left (4): sync_items, sync_changed, sync_devices, sync_links · notSynced (5): sync_items, sync_changed, sync_devices, sync_links, sync_conflicts
- **settings** — left (1): workspace_layouts · notSynced (1): workspace_layouts (plus `SETTINGS_TABLE`, `OTHER_SETTINGS`, `LEFT_SETTINGS` in `exportTables/settings.ts`)
- **memory** — left (4): memory_vectors, forest_read_grants, forest_read_prompts, forest_proposals · notSynced (4): forest_read_grants, forest_read_prompts, forest_proposals, memory_vectors
- **team** — exported (10): team_people, team_identities, team_groups, team_members, team_sources, team_entries, team_made_from, team_access, team_log, team_log_given · left (1): team_checks · notSynced (11): team_people, team_identities, team_groups, team_members, team_sources, team_entries, team_made_from, team_access, team_log, team_log_given, team_checks
