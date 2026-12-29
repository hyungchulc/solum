# Public release checklist (#21)

Prepared for the owner's sign-off before `hyungchulc/solum` changes visibility to public.

> **Owner decision 2026-12-29 10:01 KST:** Solum is not open source for now, and the repository stays private. This checklist applies only if the owner later decides to publish.

Each item records how it was checked and what remains for the owner.

Status snapshot: **2026-12-29 (KST)**, `main` at the merge of #60.

## 1. Zero personal paths, credentials or private data

> **Scope of this scan.** The commands below are a limited snapshot of **tracked files** and **added lines in `main`'s history** at the date above. They are not a clean bill for everything that will become public. Before publishing, re-run them on the final release candidate and also check **all refs and content that will become public**: committer as well as author identities, tags, remote branches, PR/issue descriptions and attachments, release assets, plus a manual look at images and binaries. Never paste a personal email address or secret into PR descriptions, issues or commit messages either — metadata is public too.

### Tracked files (current tree)

```bash
git grep -n -I -E "/Users/[A-Za-z]|/home/[a-z]|C:\\\\Users\\\\" -- .
git grep -n -I -E "[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}" -- . ':!pnpm-lock.yaml'
git grep -n -I -E "(sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|BEGIN (RSA|OPENSSH|EC) PRIVATE KEY)" -- .
```

- [x] 143 tracked files: **no** `/Users/<name>`, `/home/<name>` or `C:\Users\<name>` paths.
- [x] **No** email addresses (other than package metadata / docs links excluded by the filter) and **no** token or private-key patterns.
- [x] No `.env`, `.solum-data/`, local workspace, or agent credential files are tracked (`.gitignore` covers them).
- [x] Example/synthetic paths only (`<workspace>`, `~/.solum`, `/tmp/...` in tests).

### Git history

```bash
git log main --format='%ae' | sort | uniq -c | sort -rn
git log main -p --no-merges | grep -E "^\+.*(/Users/[A-Za-z]|/home/[a-z]+/|gmail\.com|sk-[A-Za-z0-9]{16,})"
```

- [x] `main` history contains **no** personal filesystem paths and **no** secret patterns in added lines.
- [ ] **Owner decision — author email in history.** Five commits on `main` are authored with a personal Gmail address instead of the GitHub noreply identity: `394d019`, `d464158`, `2953cc6` (initial repo commits) and `a016d4c`, `9cbe714` (roadmap docs, merged via #22). The other 139 commits use the GitHub noreply identities. (This checklist deliberately does not repeat the address.)
  - Either accept that the address will be visible with the public history, or rewrite those authors to the GitHub noreply address with `git filter-repo --mailmap` **before** publishing. Rewriting changes every commit SHA and requires re-checking open PR branches and any other refs that will be public.
- [ ] **Owner decision — remote branches.** About 30 leftover branches from merged/closed PRs still exist on `origin`. Deleting merged/closed branch tips is clean; do not delete active lanes (`aria/native-screen-ocr-foundation-20261228`, `aria/native-capture-lifecycle-20261228`). PR/issue text and attachments on old closed PRs remain public after publishing — review them too.
- [ ] Re-run the scans on the final release candidate commit/refs and inspect the six screenshots and other binary assets by eye.

### Screenshots and fixtures

- [x] The six committed screenshots under `screenshots/` show the seeded demo workspace (`Project Orion`, sample captures) — no real user data. Re-check any new screenshot before merging.
- [ ] Owner confirms the six screenshots are still acceptable for a public README (they show the pre-redesign UI; newer views exist only in merged branches' screenshots).

## 2. Security audit

See [`docs/security.md`](docs/security.md) for the full boundary description and known limits.

- [x] Provenance Execution Gate and pre-ingest exclusions audited and documented (#46); localhost Origin/Host checks and DB file modes hardened.
- [x] MCP callers are always `agent_service`; provenance claims in arguments are ignored; commit/rollback/settings mutations denied and audited.
- [ ] Known limits to decide before public release (from `docs/security.md`):
  - same-user programs are trusted (the REST API has no password) — the per-launch secret belongs with the packaged app (#20);
  - memory plugins are code — only the user can add one, and the UI warns before running it;
  - the Tauri window has no content security policy (`csp: null` in `tauri.conf.json`) — needs a check in the packaged app (#20);
  - **the local vault/database is not encrypted (#16)** — anyone who can read the user's files or a backup can read the database; optional encryption (SQLCipher + AES-GCM) is open in #16;
  - **file modes only** — Solum relies on POSIX modes (700/600) and does not check access lists (ACLs); Windows has no such modes, and some drives (e.g. external drives without file modes) cannot take them.

## 3. Documentation and developer essentials

- [x] README: overview, screenshots, core capabilities, **architecture diagram** (added), quick start (web/dev + Tauri), MCP connection, testing commands, documentation links, proprietary license.
- [x] `CONTRIBUTING.md` (added): setup, commands, architecture rules to respect, PR rules (one feature per branch, issue link, tests, EN/KO i18n keys, independent FINAL on the same head, no personal data), memory plugin guide, security reporting.
- [x] `docs/i18n.md` translation guide; `docs/memory-plugins.md`; `docs/ROADMAP.md`; `docs/decisions.md`.
- [x] Licenses present: Solum proprietary license (`LICENSE`; free for personal, non-commercial use, companies and organizations need a separate license), Inter and Pretendard OFL texts, EvilCharts license in `apps/desktop`.
- [ ] **CI on every PR** — no `.github/workflows` exists yet. Issue #70 has the workflow ready, but pushing `.github/workflows/ci.yml` needs the GitHub App **Workflows** permission (or a manual commit in the GitHub UI).
- [ ] Repository description, topics and a public README screenshot refresh (optional, owner).
- [ ] `docs/design.md` / `docs/blueprint.md` still describe the initial v2 design; they are historical docs and link to the current design system/decisions. Owner confirms they can stay public as-is.

## 4. Owner sign-off

- [ ] History decision made (Gmail author commits: accept or rewrite).
- [ ] Branch cleanup decided (leftover merged/closed branches).
- [ ] Known security limits accepted or scheduled (#20).
- [ ] CI enabled (#70).
- [ ] Visibility changed to public and release tagged by the owner.

Workflow rule (from `docs/ROADMAP.md` and `CONTRIBUTING.md`): releases, tags and making the repository public are the owner's. A PR is merged once **all active independent reviewers** and its author give FINAL on the same head, the branch is verified against current `main`, and the required checks pass; a standing HOLD blocks the merge even with one FINAL.
