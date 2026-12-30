#!/usr/bin/env node
// Read-only merge queue observer for hyungchulc/solum. No automated write path.
// Review comments and branch/check snapshots are hints, never merge authorization.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { matchHotFiles } from "../../scripts/hot-files.mjs";

const REPO = process.env.GITHUB_REPOSITORY || "hyungchulc/solum";
const BASE = "main";
const REQUIRED_CHECK = "CI required";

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
// This heuristic is only an observation hint. It cannot establish a reviewer's
// identity, reliably clear a HOLD, or grant merge approval.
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

// Restrict the only subprocess entry point to the read operations used here.
function gh(args) {
  const command = args.slice(0, 2).join(" ");
  if (args[0] === "api") {
    // One path, no mutation flags, no request body.
    if (args.length !== 2 || !args[1].startsWith(`repos/${REPO}/`)) throw new Error("Unknown API read");
  } else if (command !== "pr list" && command !== "pr view") {
    throw new Error("Unknown PR read");
  }
  return execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}
function api(path) {
  return JSON.parse(gh(["api", path]) || "null");
}
function tryApi(path) {
  try {
    return { ok: true, data: api(path) };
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
  // Legacy calls (including manual dispatch) must fail before invoking gh.
  if (process.argv.length > 2) {
    console.error("Merge queue is observe-only; arguments, including --apply, are not accepted.");
    process.exitCode = 2;
    return;
  }
  const mainSha = api(`repos/${REPO}/commits/${BASE}`).sha;
  console.log(`Merge queue (OBSERVE ONLY) for ${REPO}, ${BASE} at ${mainSha.slice(0, 7)}`);
  console.log("No merge authorization is inferred; manual exact-head review is required.");
  const prs = loadPRs();

  for (const pr of prs) {
    const tag = `#${pr.number}`;
    const labels = labelsOf(pr);
    const risky = riskyPaths(pr.files);
    const hot = matchHotFiles(pr.files);
    const say = (decision, why) => console.log(`${tag} \t${decision}\t${why}\t${pr.title}`);
    if (risky.length) say("risk", risky.slice(0, 4).join(", "));
    if (hot.length) say("hot", hot.map((group) => group.id).join(", "));

    if (pr.isDraft) { say("blocked", "draft"); continue; }
    if (labels.includes("hold")) { say("blocked", "hold label"); continue; }
    const hold = standingHold(pr.comments);
    if (hold) { say("blocked", `possible standing HOLD in comments: ${hold}`); continue; }

    if ((risky.length || labels.includes("needs-review")) && !approvedReview(pr.number)) {
      say("attention", "risky or needs-review; no approving GitHub review detected");
    }
    const check = requiredCheckState(pr.headRefOid);
    if (check !== "success") { say("blocked", `required check "${REQUIRED_CHECK}" is ${check}`); continue; }

    if (pr.mergeable === "CONFLICTING" || pr.mergeStateStatus === "DIRTY") {
      say("blocked", "conflicts with main; author must resolve");
      continue;
    }
    const behind = behindBy(pr.headRefOid);
    if (behind > 0) {
      say("blocked", `behind ${BASE} by ${behind}; manual branch update and fresh review needed`);
      continue;
    }
    say("manual review required", `CI green on ${pr.headRefOid}; verify current main, every reviewer's FINAL and all HOLDs manually`);
  }
  console.log("Observation complete. No repository changes made.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
