#!/usr/bin/env node
// Hot files of the parallel agent lanes (#473).
// Lists the hot files a change touches, who owns each one, and the test that guards it.
// Read-only: it changes no file and calls nothing outside this repository.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

// #385 (the milestone lane that held these groups) merged on 12-30 (8a4efe1b); AGENTS.md §1 says the current
// milestone's issue names the owner, and `--open` shows the open PRs already touching a group.
const MILESTONE = "one owner per milestone named on the issue — no owner named since #385 merged (8a4efe1b); check node scripts/hot-files.mjs --open";

/**
 * The shared contract files, one entry per group. `scripts/hot-files.test.mjs` fails when a pattern matches no file
 * in the repository, when a guard test is missing, or when AGENTS.md does not say the same id, owner and test.
 */
export const HOT_FILES = [
  {
    id: "db-schema",
    title: "One DB schema, migrations and the OneDb class",
    paths: ["packages/core/src/db/oneDb.ts"],
    owner: MILESTONE,
    tests: ["packages/core/src/db/oneDb.test.ts"],
    why: "every table and migration goes through this file; a table added here leaves sync and export without a decision until both tables record it (#380 + #389)",
  },
  {
    id: "decision-tables",
    title: "The export, sync and removal decision tables",
    paths: [
      "packages/core/src/transfer/exportTables.ts",
      "packages/core/src/sync/contents.ts",
      "packages/core/src/removal/places.ts",
    ],
    owner: MILESTONE,
    tests: [
      "packages/core/src/sync/contents.test.ts",
      "packages/core/src/transfer/exportAll.test.ts",
      "packages/core/src/removal/places.test.ts",
    ],
    why: "every table and column must have a decision in each table, and one new table edits all three files in one PR",
  },
  {
    id: "core-exports",
    title: "The @solum/core root export list",
    paths: ["packages/core/src/index.ts"],
    owner: "one owner per milestone named on the issue (a domain barrel is its domain lane's own)",
    tests: ["packages/core/src/exports.test.ts"],
    why: "each domain exports through its own barrel (#523); the root list keeps one line per domain and changes only when a domain folder is added or removed",
  },
  {
    id: "locale-catalogs",
    title: "The English, Korean and Japanese locale catalogs",
    paths: [
      "apps/desktop/src/i18n/locales/en.ts",
      "apps/desktop/src/i18n/locales/ko.ts",
      "apps/desktop/src/i18n/locales/ja.ts",
    ],
    owner: MILESTONE,
    tests: ["apps/desktop/src/i18n/i18n.test.ts", "apps/desktop/src/i18n/terminology.test.ts"],
    why: "the most touched files of the day (96, 95 and 75 of 220 merges); every UI string lands in all three at once",
  },
  {
    id: "daemon-app",
    title: "The daemon HTTP app and its route table",
    paths: ["packages/daemon/src/app.ts"],
    owner: MILESTONE,
    tests: ["packages/daemon/src/server.test.ts"],
    why: "every daemon route and permission entry is added to one file (91 merges in a day)",
  },
  {
    id: "model-providers",
    title: "The shared model provider list",
    paths: ["packages/core/src/models/providers.ts"],
    owner: MILESTONE,
    tests: ["packages/core/src/models/providers.test.ts"],
    why: "the providers that every picker, routing rule and quota check reads",
  },
  {
    id: "desktop-shell",
    title: "The desktop shell: App and Home",
    paths: ["apps/desktop/src/App.tsx", "apps/desktop/src/components/HomeView.tsx"],
    owner: MILESTONE,
    tests: ["apps/desktop/src/app.test.ts"],
    why: "every page, modal and shortcut is wired in App.tsx (38 merges in a day), and the milestone rebuilds Home",
  },
];

/** Repo-relative POSIX path. */
export function normalizePath(path) {
  return String(path).trim().replace(/\\/g, "/").replace(/^\.\//, "");
}

/** `*` stays inside one folder, `**` crosses folders, `?` is one character. */
export function globToRegExp(pattern) {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") { out += ".*"; i++; }
      else out += "[^/]*";
    } else if (ch === "?") out += "[^/]";
    else out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`);
}

const COMPILED = HOT_FILES.map((group) => ({ group, regexes: group.paths.map(globToRegExp) }));

/** The hot-file groups that the given repo-relative paths touch, with the paths that matched. */
export function matchHotFiles(paths) {
  const touched = new Map();
  for (const raw of paths) {
    const path = normalizePath(raw);
    if (!path) continue;
    for (const { group, regexes } of COMPILED) {
      if (!regexes.some((regex) => regex.test(path))) continue;
      if (!touched.has(group.id)) touched.set(group.id, { ...group, matched: [] });
      const hit = touched.get(group.id);
      if (!hit.matched.includes(path)) hit.matched.push(path);
    }
  }
  return [...touched.values()].map((hit) => ({ ...hit, matched: hit.matched.sort() }));
}

/**
 * Reads the hot-file lines of a PR body: `- <group>: owner <who agreed>; test <path>[, <path>]`.
 * Backticks, `*` bullets and CRLF are accepted.
 */
export function parseHotFileLines(body) {
  const found = new Map();
  for (const raw of String(body ?? "").split(/\r?\n/)) {
    const line = raw.replace(/`/g, "").trim();
    const match = /^[-*]\s+([a-z][a-z0-9-]*)\s*:\s*owner\s+(.+?)\s*;\s*test\s+(.+?)\s*$/.exec(line);
    if (!match) continue;
    const [, id, owner, tests] = match;
    const list = tests.split(/[,+]/).map(normalizePath).filter(Boolean);
    found.set(id, { owner: owner.trim(), tests: list });
  }
  return found;
}

const PLACEHOLDER = /^(<.*>|tbd|todo|who|someone|owner|n\/a)$/i;

/** What the PR body still owes the hot-file contract. An empty list means it says what AGENTS.md asks. */
export function checkBody(touched, body, root = ROOT) {
  const lines = parseHotFileLines(body), problems = [];
  for (const hit of touched) {
    const line = lines.get(hit.id);
    if (!line) {
      problems.push(`no "${hit.id}" line: add "- ${hit.id}: owner <who agreed>; test ${hit.tests[0]}" under "## Hot files"`);
      continue;
    }
    if (PLACEHOLDER.test(line.owner)) problems.push(`"${hit.id}" line: name who agreed to the hot-file edit instead of "${line.owner}"`);
    if (!line.tests.length) problems.push(`"${hit.id}" line: name the test that covers the change`);
    for (const test of line.tests) {
      if (!existsSync(join(root, test))) problems.push(`"${hit.id}" line: test file ${test} does not exist in this repository`);
    }
  }
  return problems;
}

/** The repo-relative paths of this branch: changed against the merge-base with `base`, staged or not, plus untracked. */
export function touchedPaths(base = "origin/main", root = ROOT) {
  const git = (args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
  const mergeBase = git(["merge-base", base, "HEAD"]).trim();
  const changed = git(["diff", "--name-only", mergeBase]).split("\n");
  const untracked = git(["ls-files", "--others", "--exclude-standard"]).split("\n");
  return [...new Set([...changed, ...untracked].map(normalizePath).filter(Boolean))].sort();
}

/** The lines to put under "## Hot files" in the PR body. */
export function templateLines(touched) {
  if (!touched.length) return "## Hot files\n\nnone";
  return ["## Hot files", "", ...touched.map((hit) => `- ${hit.id}: owner <who agreed>; test ${hit.tests[0]}`)].join("\n");
}

export function report(touched) {
  if (!touched.length) return "No hot files touched (see AGENTS.md).";
  const lines = [`Hot files touched: ${touched.length} group(s) (see AGENTS.md)`, ""];
  for (const hit of touched) {
    lines.push(`${hit.id} — ${hit.title}`);
    lines.push(`  files: ${hit.matched.join(", ")}`);
    lines.push(`  owner: ${hit.owner}`);
    lines.push(`  guard tests: ${hit.tests.join(", ")}`);
    lines.push(`  why: ${hit.why}`);
    lines.push(`  PR body: - ${hit.id}: owner <who agreed>; test ${hit.tests[0]}`);
    lines.push("");
  }
  lines.push("Put one line per group under \"## Hot files\" in the PR body, then check the body:");
  lines.push("  node scripts/hot-files.mjs --body <pr-body-file>");
  return lines.join("\n");
}

const PUBLIC_HIT = ({ id, title, owner, tests, why, matched: files }) => ({ id, title, owner, tests, why, files });

/** Read-only `gh` JSON query in this repository (it uses the caller's own `gh` login). */
function ghJson(args) {
  const out = execFileSync("gh", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(out || "null");
}

/** `--pr` numbers read one PR each; `--open` reads every open PR. Both only ever run `gh pr view` or `gh pr list`. */
function loadPullRequests(options) {
  if (options.open) {
    const list = ghJson(["pr", "list", "--state", "open", "--limit", "200", "--json", "number,title,url,state,isDraft,files,body"]);
    return [...(list ?? [])].sort((a, b) => a.number - b.number);
  }
  return options.pr.map((number) => ghJson(["pr", "view", String(number), "--json", "number,title,url,state,isDraft,files,body"]));
}

/** One pull request's hot groups and PR-body check, from a `gh pr view` / `gh pr list` record. */
export function summarizePr(pr, root = ROOT) {
  const files = (pr.files ?? []).map((file) => (typeof file === "string" ? file : file.path));
  const touched = matchHotFiles(files);
  return {
    number: pr.number,
    title: pr.title ?? "",
    url: pr.url ?? "",
    state: pr.state ?? "",
    isDraft: Boolean(pr.isDraft),
    touched,
    problems: checkBody(touched, pr.body ?? "", root),
  };
}

/** The hot groups the given PR summaries touch, in HOT_FILES order, with the PRs and files of each. */
export function groupPrsByHotFile(prs) {
  const groups = [];
  for (const group of HOT_FILES) {
    const entries = [];
    for (const pr of prs) {
      const hit = pr.touched.find((candidate) => candidate.id === group.id);
      if (hit) entries.push({ number: pr.number, files: hit.matched });
    }
    if (!entries.length) continue;
    entries.sort((a, b) => a.number - b.number);
    groups.push({ id: group.id, title: group.title, owner: group.owner, tests: group.tests, why: group.why, prs: entries, overlap: entries.length > 1 });
  }
  return groups;
}

/** One block per hot group naming every PR that touches it; a group touched by two or more PRs is flagged. */
export function prBoard(prs, { details = true } = {}) {
  if (!prs.length) return "No pull requests found.";
  const label = (pr) => `#${pr.number} ${pr.title}${pr.isDraft ? " [draft]" : ""}`;
  const groups = groupPrsByHotFile(prs);
  if (!groups.length) return `No hot files touched by ${prs.length} PR(s) (see AGENTS.md): ${prs.map(label).join(", ")}`;
  const lines = [`Hot files across ${prs.length} PR(s) (see AGENTS.md):`, ""];
  for (const group of groups) {
    lines.push(`${group.id} — ${group.title}`);
    lines.push(`  owner: ${group.owner}`);
    lines.push(`  guard tests: ${group.tests.join(", ")}`);
    for (const entry of group.prs) {
      const pr = prs.find((candidate) => candidate.number === entry.number);
      const notes = [];
      if (pr.isDraft) notes.push("draft");
      notes.push(pr.problems.length ? `body check: ${pr.problems.length} problem(s)` : "body check: ok");
      lines.push(`  #${pr.number}  ${pr.title}  [${notes.join("; ")}]`);
      lines.push(`        files: ${entry.files.join(", ")}`);
    }
    if (group.overlap) {
      lines.push(`  OVERLAP: ${group.prs.length} PRs touch ${group.id} (${group.prs.map((entry) => `#${entry.number}`).join(", ")}) — one owner edits it per milestone; coordinate before merging (AGENTS.md §1)`);
    }
    lines.push("");
  }
  const none = prs.filter((pr) => !pr.touched.length);
  if (none.length) lines.push(`No hot files touched: ${none.map(label).join(", ")}`);
  const flagged = details ? prs.filter((pr) => pr.problems.length) : [];
  if (flagged.length) {
    if (lines[lines.length - 1] !== "") lines.push("");
    lines.push("PR body problems:");
    for (const pr of flagged) {
      lines.push(`  #${pr.number} ${pr.title} — ${pr.problems.length} problem(s)`);
      for (const problem of pr.problems) lines.push(`    - ${problem}`);
    }
  }
  return lines.join("\n").trimEnd();
}

const USAGE = `Usage: node scripts/hot-files.mjs [options]

Lists the hot files this branch touches (diff against origin/main), with the owner
of each group, the guard test, and the line to put under "## Hot files" in the PR body.
See AGENTS.md for the ownership and claim rules.

  --base <ref>       compare with the merge-base of <ref> (default: origin/main)
  --files <a,b,...>  check these paths instead of a git diff (may be repeated)
  --template         print only the "## Hot files" lines to paste into the PR body
  --body <file>      also check a PR body file; exit 1 when a touched group is missing
  --pr <number>      show the hot groups and body check of the given PR(s) (gh, read-only);
                     repeatable or comma-separated; two PRs in one group are flagged
  --open             show which open PR(s) touch each hot group, overlaps flagged (gh, read-only)
  --json             print machine-readable JSON
  -h, --help         show this message

Exit codes: 0 ok, 1 the PR body check found a problem (--body, --pr), 2 usage, git or gh error.
Read-only: nothing is changed.`;

function main(argv) {
  const options = { base: null, files: null, body: null, json: false, template: false, pr: [], open: false };
  const value = (name, i) => {
    const given = argv[i];
    if (given === undefined) throw new Error(`${name} needs a value`);
    return given;
  };
  try {
    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i];
      if (arg === "-h" || arg === "--help") { console.log(USAGE); return 0; }
      else if (arg === "--json") options.json = true;
      else if (arg === "--template") options.template = true;
      else if (arg === "--open") options.open = true;
      else if (arg === "--base") options.base = value(arg, ++i);
      else if (arg === "--body") options.body = value(arg, ++i);
      else if (arg === "--pr") {
        for (const part of value(arg, ++i).split(",")) {
          const digits = part.trim().replace(/^#/, "");
          if (!/^\d+$/.test(digits)) throw new Error(`--pr needs a PR number, got "${part.trim()}"`);
          const number = Number(digits);
          if (!options.pr.includes(number)) options.pr.push(number);
        }
      } else if (arg === "--files") {
        options.files = options.files ?? [];
        options.files.push(...value(arg, ++i).split(",").map(normalizePath).filter(Boolean));
      } else throw new Error(`unknown argument: ${arg}`);
    }
    if (options.open && options.pr.length) throw new Error("choose --pr or --open, not both");
    if ((options.open || options.pr.length) && (options.base !== null || options.files !== null || options.body !== null || options.template)) {
      throw new Error("--pr and --open cannot be combined with --base, --files, --template or --body");
    }
  } catch (error) {
    console.error(`${error.message}\n\n${USAGE}`);
    return 2;
  }

  if (options.open || options.pr.length) {
    let prs;
    try {
      prs = loadPullRequests(options);
    } catch (error) {
      console.error(`Could not read the pull request(s) with gh: ${String(error.stderr || error.message).split("\n")[0]}`);
      return 2;
    }
    if (!Array.isArray(prs) || prs.some((pr) => !pr || typeof pr.number !== "number")) {
      console.error("Could not read the pull request(s) with gh: unexpected response");
      return 2;
    }
    const summaries = prs.map((pr) => summarizePr(pr));
    const groups = groupPrsByHotFile(summaries);
    if (options.json) {
      console.log(JSON.stringify({
        prs: summaries.map((pr) => ({ ...pr, touched: pr.touched.map(PUBLIC_HIT) })),
        groups,
      }, null, 2));
    } else {
      console.log(prBoard(summaries, { details: !options.open }));
    }
    return !options.open && summaries.some((pr) => pr.problems.length) ? 1 : 0;
  }

  let paths;
  try {
    paths = options.files ?? touchedPaths(options.base ?? "origin/main");
  } catch (error) {
    console.error(`Could not read the changed paths: ${String(error.message).split("\n")[0]}`);
    return 2;
  }
  const touched = matchHotFiles(paths);

  let problems = [];
  if (options.body !== null) {
    let body;
    try {
      body = readFileSync(options.body, "utf8");
    } catch (error) {
      console.error(`Could not read the PR body: ${error.message}`);
      return 2;
    }
    problems = checkBody(touched, body);
  }

  if (options.json) {
    console.log(JSON.stringify({
      touched: touched.map(PUBLIC_HIT),
      ...(options.body !== null && { problems }),
    }, null, 2));
  } else if (options.template) {
    console.log(templateLines(touched));
  } else {
    console.log(report(touched));
    if (options.body !== null) {
      console.log("");
      if (problems.length) {
        console.log(`PR body check: ${problems.length} problem(s)`);
        for (const problem of problems) console.log(`  - ${problem}`);
      } else console.log("PR body check: ok");
    }
  }
  return problems.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
