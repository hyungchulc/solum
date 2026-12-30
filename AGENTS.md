# AGENTS.md — parallel agent lanes

Several agent lanes work on this repository at the same time, under the owner account. This file is the
coordination contract between them: who may edit the shared hot files, how to claim work before starting, and what
a pull request that touches a hot file has to say. The review and merge gate is in
[`docs/review-flow.md`](docs/review-flow.md); the general contribution rules are in [`CONTRIBUTING.md`](CONTRIBUTING.md).
Read all three before you open a branch.

These rules answer what parallel lanes cost on 2026-12-29 (#473): 220 merges in a day, 38 of 63 open PRs
`CONFLICTING`, and one break that was green on each of its two PRs and red on `main` (#380 added `trash.imported`,
#389's `sync/contents.ts` did not record it, and four lanes then wrote the same repair).

## 1. One owner per contract file, per milestone

For each milestone, exactly one lane owns each contract file below (a "hot file"). Every other lane:

- does **not** edit it in its branch;
- proposes the change on the issue or the pull request — or waits for the owner to make it;
- rebases after the owner's change has landed.

A change of owner is an issue comment that names the file and the new owner. The list below is also in
[`scripts/hot-files.mjs`](scripts/hot-files.mjs); `scripts/hot-files.test.mjs` (run by required CI) fails when this
file and that list disagree, or when a listed file or guard test no longer exists.

| Group | Hot files | Who edits it now | Guard test |
| --- | --- | --- | --- |
| `db-schema` | `packages/core/src/db/oneDb.ts` | one owner per milestone named on the issue — no owner named since #385 merged (8a4efe1b); check node scripts/hot-files.mjs --open | `packages/core/src/db/oneDb.test.ts` |
| `decision-tables` | `packages/core/src/transfer/exportTables.ts`, `packages/core/src/sync/contents.ts`, `packages/core/src/removal/places.ts` | one owner per milestone named on the issue — no owner named since #385 merged (8a4efe1b); check node scripts/hot-files.mjs --open | `packages/core/src/sync/contents.test.ts`, `packages/core/src/transfer/exportAll.test.ts`, `packages/core/src/removal/places.test.ts` |
| `core-exports` | `packages/core/src/index.ts` | one owner per milestone named on the issue (a domain barrel is its domain lane's own) | `packages/core/src/exports.test.ts` |
| `locale-catalogs` | `apps/desktop/src/i18n/locales/en.ts`, `apps/desktop/src/i18n/locales/ko.ts`, `apps/desktop/src/i18n/locales/ja.ts` | one owner per milestone named on the issue — no owner named since #385 merged (8a4efe1b); check node scripts/hot-files.mjs --open | `apps/desktop/src/i18n/i18n.test.ts`, `apps/desktop/src/i18n/terminology.test.ts` |
| `daemon-app` | `packages/daemon/src/app.ts` | one owner per milestone named on the issue — no owner named since #385 merged (8a4efe1b); check node scripts/hot-files.mjs --open | `packages/daemon/src/server.test.ts` |
| `model-providers` | `packages/core/src/models/providers.ts` | one owner per milestone named on the issue — no owner named since #385 merged (8a4efe1b); check node scripts/hot-files.mjs --open | `packages/core/src/models/providers.test.ts` |
| `desktop-shell` | `apps/desktop/src/App.tsx`, `apps/desktop/src/components/HomeView.tsx` | one owner per milestone named on the issue — no owner named since #385 merged (8a4efe1b); check node scripts/hot-files.mjs --open | `apps/desktop/src/app.test.ts` |

`#385` merged on 12-30 (`8a4efe1b`), so the six groups that named its lane name no owner now. An owner is whoever
the issue names for the current milestone (a `claim:` comment, section 2, or an owner comment as above);
`node scripts/hot-files.mjs --open` shows the open PRs that already touch a group and flags a group two of them touch.

A domain's own barrel `packages/core/src/<domain>/index.ts` belongs to that domain's lane (its own export lines
only). The root `packages/core/src/index.ts` keeps one line per domain since #523, so it changes only when a domain
folder is added or removed.

The guard test is the test that holds the contract: the one that fails for a table or column nobody decided about
(`contents.test.ts`, `exportAll.test.ts`, `places.test.ts`), for a locale key missing in one catalog
(`i18n.test.ts`, `terminology.test.ts`), or for a barrel line that leaves its folder (`exports.test.ts`). It is what
tells a lane that its change and the contract do not match yet.

### Land contracts first, then dependents rebase

A schema or interface change lands **before** the change that reads it or adds a decision for it, never beside it.
#380 and #389 are the case to remember: both were green alone, the combined tree was red on `main`, and it blocked
every lane until the column was recorded. Write the decision or the contract into the same pull request as the table
that needs it, or wait for the owner's change to merge and then rebase.

## 2. Claim before you start

Before you pick up an issue, a slice, or a break on `main`:

1. Read the issue's comments for a live claim on that issue, or on the files you are about to change.
2. If it is free, post one comment in this form before you open the branch or the pull request:

   ```
   claim: <branch> / #<issue>
   ```

   Add one line naming the files you expect to touch when that is not obvious from the issue.
3. When the pull request is merged or abandoned, post `release: <branch> / #<issue>`.

A live claim belongs to its lane until it is released. When you find a break that is already claimed — #362, #383,
#467 and #468 each wrote the same `trash.imported` repair, and #467/#468 duplicated each other — add a comment to the
claim instead of opening a competing pull request.

## 3. Pull requests that touch a hot file

Run the check before you push:

```bash
node scripts/hot-files.mjs                       # hot groups on this branch (diff against origin/main)
node scripts/hot-files.mjs --base main           # compare with another ref
node scripts/hot-files.mjs --files a.ts,b.ts     # check paths you name
node scripts/hot-files.mjs --template            # the lines to paste under "## Hot files"
node scripts/hot-files.mjs --body pr-body.md     # check the PR body you wrote
node scripts/hot-files.mjs --pr 583              # a PR's hot groups and body check (repeatable, comma-separated)
node scripts/hot-files.mjs --open                # every open PR, grouped by hot group, overlaps flagged
```

`--pr <number>` and `--open` read pull requests with your own `gh` login (read-only: `gh pr view` / `gh pr list`).
Use them before you start a branch: `--open` shows which open pull requests already touch the group you are about
to edit, and a group two of them touch is flagged `OVERLAP` — only its owner edits it, so coordinate before both
are merged (section 1).

The PR body carries one line per touched group under `## Hot files`:

```
- decision-tables: owner <who agreed>; test packages/core/src/sync/contents.test.ts
```

- **owner** is who agreed to the hot-file edit — the lane or person named in the issue claim. A placeholder
  (`<who agreed>`, TBD) fails the check.
- **test** is the guard test that covers the change, named by its repo path. It must exist in the repository.

The locale catalogs conflict in nearly every merge, because everybody adds rows at their end. In the middle of a
`git merge`, `node scripts/merge-catalogs.mjs` settles the three files by key and stages them; a row that both sides
changed differently is named and left to you. Before you push new texts, `node scripts/merge-catalogs.mjs --place`
moves them to a place of your branch in the middle, where the rows of others do not conflict with them.

The observe-only merge queue prints a `hot <groups>` line for open pull requests that touch a hot file (see
[`docs/review-flow.md`](docs/review-flow.md)). The hint is advisory, like every other observer signal; the check
itself is the author's.

## 4. Adding or splitting a hot file

When a hot file is split (as `packages/core/src/index.ts` was in #523, or the locale catalogs and decision tables
planned in #473), update [`scripts/hot-files.mjs`](scripts/hot-files.mjs), its guard tests and this table in the same
pull request; the test fails until they match again. Add an entry for a new shared contract file rather than letting
merges find it for you.
