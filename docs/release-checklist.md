# Public release checklist (#21)

Prepared for the owner's sign-off before Solum's first **public app release**.

> **Owner decision (2026-12-29, #161; updated 21:55–22:07 KST):** Solum is proprietary software, not open source. The source repository remains **private** with no publication or visibility change until fresh owner approval. `LICENSE` covers authorized Source and Builds: personal non-commercial self-build is free, official packaged/signed/auto-updating installers may be offered separately (free or paid), companies and organizations need a separate prior written license from `@hyungchulc` regardless of build method, and unauthorized resale, rebranding, repackaging, and redistribution are prohibited. Official app builds continue to target a separate release channel (#173).

The checked source-audit items below are historical evidence, not current release certification. The unchecked artifact, website and owner gates apply to the exact release candidate.

Historical source audit: **2026-12-29 (KST)**, `main` at the merge of #60. All release-candidate items must be checked afresh.

## 1. Zero personal paths, credentials or private data

> **Scope of the historical scan.** The commands below examined tracked files and added lines in `main` history at the snapshot date. They did not examine the final downloadable app, compiled resource files, update feed, or website. Keep the private source repository private; do not expose its history, PRs, issues, attachments or raw build logs as release artifacts. Re-run the tracked-tree scan on the exact candidate commit, review the output locally, and inspect all files that will actually be distributed.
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
- Historical finding: some commits use the owner's personal author email. The repository is private, so public-history rewriting and remote branch deletion are **not release prerequisites**. Do not rewrite history or delete branches for this checklist. Check that generated public artifacts, build metadata, release notes and public links do not expose private identities or paths.
- [ ] Re-run the tracked-file checks on the exact candidate source, then inspect the actual distribution files below. Keep evidence private and redact any discovered secrets.

### Exact downloadable app and public release channel (not yet checked)

- [ ] Record the source commit, build version, architecture, builder, and hashes of the final signed/notarized app bundle, DMG/ZIP and any installer or updater archive. Inspect the extracted **final** artifacts, not a debug build or source tree.
- [ ] Scan bundle contents, compiled frontend assets/source maps, executable strings, entitlements, manifests, config, and packaged daemon/Node resources for personal paths, credentials, private data, test fixtures, developer dependencies and machine-specific assumptions. Inspect image/audio/video assets manually; text-pattern scans alone are insufficient. For Linux, `pnpm build:linux:package` refuses a package with a path or the name of the building computer in it, or with a home folder or a key in Solum's own files.
- [ ] Verify packaged runtime notices and the owner-approved app license, including all actual third-party components. `licenses/OFL-Inter.txt`, `licenses/OFL-Pretendard.txt` and `licenses/third-party-notices.json` (made from the lock files, shown in **Settings → About Solum → Licences**) are in the package on every system. Keep upstream notices intact; do not put the private repository or source archives in the download channel.
- [ ] Install the exact release candidate in a clean supported environment with disposable data: first launch, daemon ownership/startup/shutdown, upgrade, existing workspace preservation, permissions, and failure recovery. Record what is actually tested on macOS; unverified OS/architectures remain unverified.
- [ ] Verify the separate public distribution channel (#173): exact artifact hashes and sizes, signing/notarization, update feed URLs and version, no private or expiring credential-bearing URLs, no private repository/source paths or private build logs. Test updater/install and a failure/recovery path using disposable data.
- [ ] Establish the authenticated native daemon endpoint and per-request binding (#20) before enabling packaged workspace access. The integrated native transport refuses access until authenticated health; verify the exact installed candidate end to end before marking this gate complete.
- [ ] **Instrumented CSP QA (#243):** on a separately identified QA build of the candidate source with the production CSP unchanged, observe `securitypolicyviolation` events from document start. First prove the observer with a deliberately blocked, inert synthetic local resource; then clear the control counts and exercise Home/chat, One DB, Memory, Scheduler, Security, Settings, quick capture, meeting playback, gallery, chart and download using disposable data. Require the expected functionality and no unexpected violations; retain only sanitized directive names/counts. If using a standalone WKWebView/HTTP fixture with candidate frontend bytes, record it as supporting evidence, not verification of Tauri's packaged origin, generated CSP or IPC.
- [ ] **Unchanged signed/notarized candidate (#243):** separately exercise the same flows on the actual distribution artifact, with its shipping features and entitlements unchanged, and verify render/playback/download, daemon calls and visible errors. Do not enable devtools, add instrumentation or change the CSP in the shipping artifact to make the Inspector available. Record any enforcement/observability gaps; instrumented QA evidence and stock functional smoke do not by themselves prove that the stock artifact emitted zero CSP violations.

Historical supporting QA evidence (before the packaged loopback block, 2026-12-29, macOS arm64, source `b0715daebec0672badb67b02b7f604d013b933ee`): a nonpersistent offscreen WKWebView loaded production frontend bytes over an isolated loopback HTTP fixture with the unmodified production policy as a response header. The inert cross-origin local-image control produced one `img-src` event and zero requests to the blocked endpoint. In a fresh document, the built frontend bootstrapped from a disposable daemon; same-origin and cross-origin loopback fetch, same-origin and data PNG decode, bitmap-to-canvas, inline styles and a synthetic Blob download (bytes verified to an isolated destination) passed with zero observed CSP events. Media metadata/playback was **not verified**: the offscreen harness timed out before issuing a media request, including a muted QA-only attempt. This is not installed-app QA, does not exercise Tauri's generated policy/IPC, and does not satisfy either checkbox above. No OS preferences or release features were changed.

- [ ] Verify public website/materials (#174), download links, screenshots, changelog, privacy/what-leaves-the-computer statements, license and company contact guidance against the exact shipped build. No personal email, private links, or user content in public assets.
### Screenshots and fixtures

- [x] At the historical audit, the six committed screenshots under `screenshots/` showed synthetic demo data, not real user data.
- [ ] Re-check each screenshot and demo recording that will actually appear on the public website, docs or launch materials; use a disposable synthetic workspace. The private README is not automatically a public artifact.

## 2. Security audit

See [`docs/security.md`](security.md) for the full boundary description and known limits.

- [x] Provenance Execution Gate and pre-ingest exclusions audited and documented (#46); localhost Origin/Host checks and DB file modes hardened.
- [x] MCP callers are always `agent_service`; provenance claims in arguments are ignored; commit/rollback/settings mutations denied and audited.
- [ ] Known limits to decide before public release (from `docs/security.md`):
  - same-user programs are trusted (the REST API has no password) — the per-launch secret belongs with the packaged app (#20);
  - memory plugins are code — only the user can add one, and the UI warns before running it;
  - the Tauri window's content security policy (`app.security.csp` in `tauri.conf.json`, guarded by `apps/desktop/src/csp.test.ts`) is set but has not been checked in the packaged app (#20) — see the checkbox below;
  - **the local vault/database is not encrypted (#16)** — anyone who can read the user's files or a backup without encryption can read the database; optional encryption (SQLCipher + AES-GCM) is open in #16;
  - **file modes only** — Solum relies on POSIX modes (700/600) and does not check access lists (ACLs); Windows has no such modes, and some drives (e.g. external drives without file modes) cannot take them.

## 3. Documentation and developer essentials

- [x] README: overview, screenshots, core capabilities, **architecture diagram** (added), quick start (web/dev + Tauri), MCP connection, testing commands, documentation links, proprietary license.
- [x] `CONTRIBUTING.md` (added): setup, commands, architecture rules to respect, PR rules (one feature per branch, issue link, tests, EN/KO i18n keys, independent FINAL on the same head, no personal data), memory plugin guide, security reporting.
- [x] `docs/i18n.md` translation guide; `docs/memory-plugins.md`; `docs/ROADMAP.md`; `docs/decisions.md`.
- [x] Licenses present: Solum proprietary license (`LICENSE`; personal non-commercial self-build from authorized source free, official builds/updates offered separately, companies and organizations need a separate prior written license regardless of build method, unauthorized resale/rebranding/repackaging/redistribution prohibited), Inter and Pretendard OFL texts, EvilCharts license in `apps/desktop`, Reprise MIT notice in `docs/third-party/reprise-MIT.txt`, Unicode notice for the names of time zones in `docs/third-party/unicode-3.0.txt`; the installed package stages the font texts and the generated third-party notice list (`scripts/third-party-notices.mjs`, `scripts/stage-licenses.mjs`) and shows them in **Settings → About Solum → Licences**.
- [ ] **CI on every PR** — no `.github/workflows` exists yet. Issue #70 has the workflow ready, but pushing `.github/workflows/ci.yml` needs the GitHub App **Workflows** permission (or a manual commit in the GitHub UI).
- [ ] Public-facing quickstart, screenshots, privacy/data policy, license and company contact guidance (#174) are consistent with the exact app version and known limitations.
- [ ] Select and review any developer docs that will be copied to public materials. The source repository and its historical design/blueprint docs remain private by default.

## 4. Owner sign-off

- [ ] Review exact candidate hashes, security limits and first-run/updater verification evidence (#20, #173).
- [ ] Review public website, privacy/data disclosures, approved licensing and bundled third-party notices.
- [ ] CI enabled or owner acknowledges the verified local checks and remaining CI gap (#70).
- [ ] Confirm the source repository remains private and no private source/history/PR metadata is present in public downloads or materials.
- [ ] Owner authorizes the exact signed/notarized build and public distribution release/tag. No repository visibility change is part of this release.

Workflow rule (from `docs/ROADMAP.md` and `CONTRIBUTING.md`): release, tag, distribution and any future change of repository visibility remain the owner's decisions. A PR is merged once **all active independent reviewers** and its author give FINAL on the same head, the branch is verified against current `main`, and required checks pass; a standing HOLD blocks the merge even with one FINAL. Passing a source PR or this checklist does not itself authorize publication.
