#!/usr/bin/env node
// Merge queue for hyungchulc/solum (#218). The queue is the only writer to main.
// Dry run by default: prints decisions and changes nothing. Pass --apply to act.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const REPO = process.env.GITHUB_REPOSITORY || "hyungchulc/solum";
const BASE = "main";
const MAX_MERGES = 3;
const REQUIRED_CHECK = "CI required";
const APPLY = process.argv.includes("--apply");
const MARKER = "<!-- solum-merge-queue -->";

// Risky areas from #218: vault, crypto, auth/oauth, permissions/RLS, telemetry,
// signing/notarization, update feed. Matched on changed paths.
export const RISKY_PATTERNS = [
  /(^|\/)vault/i,
  /(^|\/)security\//i,
  /keychain/i,
  /credential/i,
  /workspaceKey/i,
  /scrubSecrets/i,
  /provenanceGate/i,
  /(^|\/)[^/]*(crypt|cipher|encrypt)[^/]*$/i,
  /(^|\/)backup\/(age|encryption)/i,
  /oauth/i,
  /(^|\/)auth/i,
  /mcpAccounts/i,
  /permission/i,
  /(^|\/)rls/i,
  /capabilities\//i,
  /telemetr/i,
  /(^|\/)[^/]*(signing|notariz|codesign)[^/]*$/i,
  /update[-_]?feed/i,
  /(^|\/)updater/i,
  /^\.github\/workflows\/merge-queue\.yml$/,
  /^\.github\/scripts\/merge-queue\.mjs$/,
];

export function riskyPaths(files) {
  return files.filter((f) => RISKY_PATTERNS.some((re) => re.test(f)));
}

// Review verdicts are PR comments (every agent posts as the owner account).
// A HOLD verdict is a comment whose opening states HOLD ("... HOLD exact", "HOLD on",
// ": HOLD", "safety HOLD remains"). Mentions like "Fixed the X HOLD" are not verdicts.
// A verdict blocks until a later comment says that HOLD is resolved, withdrawn,
// lifted or cleared. An author's own FINAL does not clear it. The `hold` label is
// the reliable switch; this only covers HOLDs written before labels existed.
export function isHoldVerdict(body) {
  const head = (body || "").replace(/[*_]/g, "").slice(0, 220);
  if (/^\s*(fixed|author|addressed|resolved)/i.test(head)) return false;
  return /\bHOLD\b\s+(on|exact|for|remains|before|until)\b|\b(review|Mac|parallel|safety|browser|lane)\b[^.\n]{0,40}\bHOLD\b\s*(exact|on|for|remains|:|$)|:\s*HOLD\b|\bHOLD\b\s+remains/m.test(head);
}

export function standingHold(comments) {
  // Count open HOLD verdicts. A comment that resolves HOLDs closes one of them,
  // unless it says all holds are resolved. A later HOLD keeps the PR blocked.
  let open = 0;
  let last = null;
  for (const c of comments) {
    const head = (c.body || "").slice(0, 300);
    const mentionsClear = /holds?\b[^.]{0,40}\b(resolved|withdrawn|lifted|cleared)\b|\b(resolved|withdrawn|lifted|cleared)\b[^.]{0,20}\bholds?\b/i.test(head)
      && !/\bremains\b/i.test(head)
      && !/\bnot\b[^.]{0,20}\b(resolved|withdrawn|lifted|cleared)\b/i.test(head);
    if (isHoldVerdict(c.body)) {
      open++;
      last = head.replace(/\n/g, " ").slice(0, 140);
      continue;
    }
    if (mentionsClear && open > 0) {
      open = /\b(all|both|those|every)\b[^.]{0,20}\bholds\b|\bholds\b[^.]{0,20}\b(all|resolved)\b/i.test(head) && /\bholds\b/i.test(head) ? 0 : open - 1;
    }
  }
  return open > 0 ? last : null;
}

export function independentFinalOnHead(comments, headSha) {
  return comments.some((c) => {
    const body = c.body || "";
    if (!/independent/i.test(body)) return false;
    if (!/\bFINAL\b/.test(body)) return false;
    if (/\b(not|no|never)\b[^.\n]{0,30}\bFINAL\b/i.test(body)) return false;
    if (/\bHOLD\b/.test(body.slice(0, 300))) return false;
    return body.includes(headSha);
  });
}

function gh(args, input) {
  return execFileSync("gh", args, { encoding: "utf8", input, maxBuffer: 64 * 1024 * 1024 });
}
function api(path, opts = {}) {
  const args = ["api", path];
  if (opts.method) args.push("-X", opts.method);
  for (const [k, v] of Object.entries(opts.fields || {})) args.push("-f", `${k}=${v}`);
  return JSON.parse(gh(args) || "null");
}
function tryApi(path, opts) {
  try {
    return { ok: true, data: api(path, opts) };
  } catch (e) {
    return { ok: false, error: String(e.stderr || e.message) };
  }
}

function labelsOf(pr) {
  return pr.labels.map((l) => l.name.toLowerCase());
}

const workflowPathCache = new Map();
function workflowPathOf(run) {
  const m = /\/actions\/runs\/(\d+)/.exec(run.details_url || run.html_url || "");
  if (!m) return null;
  if (!workflowPathCache.has(m[1])) {
    const res = tryApi(`repos/${REPO}/actions/runs/${m[1]}`);
    workflowPathCache.set(m[1], res.ok ? res.data.path : null);
  }
  return workflowPathCache.get(m[1]);
}

function requiredCheckState(sha) {
  const runs = api(`repos/${REPO}/commits/${sha}/check-runs?per_page=100`).check_runs || [];
  const mine = runs
    .filter((r) => r.name === REQUIRED_CHECK && r.app?.slug === "github-actions")
    .filter((r) => workflowPathOf(r) === ".github/workflows/ci.yml")
    .sort((a, b) => new Date(b.started_at) - new Date(a.started_at));
  if (mine.length === 0) return "missing";
  const r = mine[0];
  if (r.status !== "completed") return "pending";
  return r.conclusion === "success" ? "success" : `failed(${r.conclusion})`;
}

function approvedReview(number) {
  const reviews = api(`repos/${REPO}/pulls/${number}/reviews?per_page=100`);
  const head = api(`repos/${REPO}/pulls/${number}`).head.sha;
  const latest = new Map();
  for (const r of reviews) {
    if (r.commit_id !== head) continue;
    if (r.state === "APPROVED" || r.state === "CHANGES_REQUESTED" || r.state === "DISMISSED") latest.set(r.user.login, r.state);
  }
  const states = [...latest.values()];
  return states.includes("APPROVED") && !states.includes("CHANGES_REQUESTED");
}

function ensureLabels() {
  const want = [
    ["hold", "b60205", "Blocks the merge queue"],
    ["needs-review", "fbca04", "Risky paths: waits for an approving review"],
    ["queue-conflict", "d93f0b", "Merge queue hit a real conflict; author must resolve"],
  ];
  for (const [name, color, description] of want) {
    const exists = tryApi(`repos/${REPO}/labels/${encodeURIComponent(name)}`);
    if (!exists.ok) tryApi(`repos/${REPO}/labels`, { method: "POST", fields: { name, color, description } });
  }
}

function comment(number, text) {
  gh(["pr", "comment", String(number), "-R", REPO, "--body", `${MARKER}\n${text}`]);
}

function alreadyCommented(pr, needle) {
  return pr.comments.some((c) => (c.body || "").includes(MARKER) && (c.body || "").includes(needle));
}

function loadPRs() {
  const list = JSON.parse(gh(["pr", "list", "-R", REPO, "--state", "open", "--limit", "100", "--json",
    "number,title,isDraft,labels,baseRefName,headRefOid,createdAt,mergeable,mergeStateStatus"]));
  return list
    .filter((p) => p.baseRefName === BASE)
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
    .map((p) => {
      const detail = JSON.parse(gh(["pr", "view", String(p.number), "-R", REPO, "--json", "files,comments"]));
      return { ...p, files: detail.files.map((f) => f.path), comments: detail.comments };
    });
}

function behindBy(headSha) {
  const cmp = api(`repos/${REPO}/compare/${BASE}...${headSha}`);
  return cmp.behind_by;
}

function main() {
  const mode = APPLY ? "APPLY" : "DRY RUN";
  const mainSha = api(`repos/${REPO}/commits/${BASE}`).sha;
  console.log(`Merge queue (${mode}) for ${REPO}, ${BASE} at ${mainSha.slice(0, 7)}`);
  if (APPLY) ensureLabels();

  const prs = loadPRs();
  let merged = 0;
  const wouldMerge = [];

  for (const pr of prs) {
    const tag = `#${pr.number}`;
    const labels = labelsOf(pr);
    const risky = riskyPaths(pr.files);
    const say = (decision, why) => console.log(`${tag} \t${decision}\t${why}\t${pr.title}`);

    if (risky.length && !labels.includes("needs-review")) {
      if (APPLY) gh(["pr", "edit", String(pr.number), "-R", REPO, "--add-label", "needs-review"]);
      labels.push("needs-review");
      console.log(`${tag} \tlabel\twould add needs-review (risky: ${risky.slice(0, 4).join(", ")})`);
    }

    if (pr.isDraft) { say("skip", "draft"); continue; }
    if (labels.includes("hold")) { say("skip", "hold label"); continue; }
    const hold = standingHold(pr.comments);
    if (hold) { say("skip", `standing HOLD in comments: ${hold}`); continue; }

    if (labels.includes("needs-review")) {
      const ok = approvedReview(pr.number) || independentFinalOnHead(pr.comments, pr.headRefOid);
      if (!ok) { say("skip", "needs-review and no approving review or independent FINAL on this head"); continue; }
    }

    const check = requiredCheckState(pr.headRefOid);
    if (check !== "success") { say("skip", `required check "${REQUIRED_CHECK}" is ${check}`); continue; }

    if (pr.mergeable === "CONFLICTING" || pr.mergeStateStatus === "DIRTY") {
      say("conflict", "conflicts with main; author must resolve");
      if (APPLY) {
        gh(["pr", "edit", String(pr.number), "-R", REPO, "--add-label", "queue-conflict"]);
        if (!alreadyCommented(pr, `conflict at ${mainSha.slice(0, 7)}`)) {
          comment(pr.number, `Merge queue: this PR conflicts with \`${BASE}\` (conflict at ${mainSha.slice(0, 7)}). Please resolve the conflict and push; the queue picks it up again after CI passes. Label \`queue-conflict\` added.`);
        }
      }
      continue;
    }

    const behind = behindBy(pr.headRefOid);
    if (behind > 0) {
      say("update", `behind ${BASE} by ${behind}; would update branch and wait for CI`);
      if (APPLY) {
        let res = tryApi(`repos/${REPO}/pulls/${pr.number}/update-branch`, { method: "PUT", fields: { expected_head_sha: pr.headRefOid, update_method: "rebase" } });
        if (!res.ok) res = tryApi(`repos/${REPO}/pulls/${pr.number}/update-branch`, { method: "PUT", fields: { expected_head_sha: pr.headRefOid } });
        if (!res.ok) {
          gh(["pr", "edit", String(pr.number), "-R", REPO, "--add-label", "queue-conflict"]);
          if (!alreadyCommented(pr, "could not update")) {
            comment(pr.number, `Merge queue: could not update this branch onto \`${BASE}\`. Please resolve and push.\n\n\`\`\`\n${res.error.slice(0, 500)}\n\`\`\``);
          }
        }
      }
      continue;
    }

    if (merged >= MAX_MERGES) { say("wait", `batch limit of ${MAX_MERGES} reached`); continue; }

    if (APPLY) {
      try {
        gh(["pr", "merge", String(pr.number), "-R", REPO, "--squash", "--match-head-commit", pr.headRefOid]);
        merged++;
        say("merged", "squash");
        if (labels.includes("queue-conflict")) gh(["pr", "edit", String(pr.number), "-R", REPO, "--remove-label", "queue-conflict"]);
      } catch (e) {
        say("error", `merge failed: ${String(e.stderr || e.message).slice(0, 200)}`);
      }
    } else {
      merged++;
      wouldMerge.push(pr.number);
      say("would merge", "squash");
    }
  }

  console.log(APPLY ? `Merged ${merged} PR(s).` : `Would merge: ${wouldMerge.length ? wouldMerge.map((n) => "#" + n).join(", ") : "none"}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
