import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runnable } from "./testing/stand-in.mjs";

const script = fileURLToPath(new URL("../.github/scripts/merge-queue.mjs", import.meta.url));
const workflow = fileURLToPath(new URL("../.github/workflows/merge-queue.yml", import.meta.url));

function fakeRun(args = []) {
  const tmp = mkdtempSync(join(tmpdir(), "solum-queue-test-"));
  const log = join(tmp, "calls");
  try {
    const fake = `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.CALLS, JSON.stringify(args) + "\\n");
const answer = (value) => console.log(JSON.stringify(value));
const fail = () => { console.error("UNEXPECTED CALL", args); process.exit(90); };
const prs = [
  [1, {}], [2, {isDraft:true}], [3, {labels:[{name:"hold"}]}],
  [4, {mergeable:"CONFLICTING"}], [5, {}], [6, {}], [7, {}], [8, {}], [9, {}]
].map(([n,x]) => ({number:n,title:"fixture "+n,baseRefName:"main",headRefOid:String(n).repeat(40),
  createdAt:"2026-01-01T00:00:00Z",labels:[],isDraft:false,mergeable:"MERGEABLE",mergeStateStatus:"CLEAN",...x}));
if (args[0] === "pr" && args[1] === "list" && args.length === 10) answer(prs);
else if (args[0] === "pr" && args[1] === "view" && args.length === 7) {
  answer({files:[{path:args[2] === "6" ? "auth.ts" : args[2] === "9" ? "packages/core/src/sync/contents.ts" : "src.ts"}],
    comments:args[2] === "8" ? [{body:"HOLD exact "+ "8".repeat(40)}] : []});
} else if (args[0] === "api" && args.length === 2) {
  const p = args[1].replace(/^repos\\/fixture\\/repo\\//,"");
  if (p === "commits/main") answer({sha:"a".repeat(40)});
  else if (p.startsWith("commits/") && p.endsWith("/check-runs?per_page=100")) {
    answer({check_runs:p.startsWith("commits/7") ? [] : [{
      name:"CI required",app:{slug:"github-actions"},details_url:"https://github.invalid/actions/runs/1",
      status:"completed",conclusion:"success",started_at:"2026-01-01T00:00:00Z"
    }]});
  } else if (p === "actions/runs/1") answer({path:".github/workflows/ci.yml"});
  else if (p === "pulls/6/reviews?per_page=100") answer([]);
  else if (p === "pulls/6") answer({head:{sha:"6".repeat(40)}});
  else if (p.startsWith("compare/main...")) answer({behind_by:p.startsWith("compare/main...5")?1:0});
  else fail();
} else fail();
`;
    // .cjs explicitly avoids ESM in the fake CLI.
    const executable = join(tmp, "gh");
    runnable(executable, fake);
    const result = spawnSync(process.execPath, [script, ...args], {
      env: { ...process.env, PATH: tmp, CALLS: log, GITHUB_REPOSITORY: "fixture/repo", GH_TOKEN: "synthetic" },
      encoding: "utf8",
    });
    let calls = [];
    try { calls = readFileSync(log, "utf8").trim().split("\n").map(JSON.parse); }
    catch (e) { if (e.code !== "ENOENT") throw e; }
    return { ...result, calls };
  } finally { rmSync(tmp, { recursive: true, force: true, maxRetries: 10 }); }
}

test("all observer branches are read-only and green CI is not authorization", () => {
  const r = fakeRun();
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.calls.length > 0);
  for (const args of r.calls) {
    assert.ok((args[0] === "api" && args.length === 2) ||
      (args[0] === "pr" && ["list","view"].includes(args[1])), JSON.stringify(args));
  }
  assert.match(r.stdout, /OBSERVE ONLY/);
  assert.match(r.stdout, /#1\s+manual review required/);
  assert.match(r.stdout, /#2\s+blocked\s+draft/);
  assert.match(r.stdout, /#3\s+blocked\s+hold label/);
  assert.match(r.stdout, /#4\s+blocked\s+conflicts with main/);
  assert.match(r.stdout, /#5\s+blocked\s+behind main/);
  assert.match(r.stdout, /#6\s+risk/);
  assert.match(r.stdout, /#6\s+attention/);
  assert.match(r.stdout, /#7\s+blocked\s+required check/);
  assert.match(r.stdout, /#8\s+blocked\s+possible standing HOLD/);
  assert.match(r.stdout, /#9\s+hot\s+decision-tables/);
  assert.match(r.stdout, /#9\s+manual review required/);
  assert.doesNotMatch(r.stdout, /#1\s+hot/);
  assert.doesNotMatch(r.stdout, /would merge|\bmerged\b/);
});

test("legacy --apply and unknown arguments fail before calling GitHub", () => {
  for (const args of [["--apply"], ["--apply=true"], ["--unknown"], ["--", "--apply"]]) {
    const r = fakeRun(args);
    assert.equal(r.status, 2, r.stderr);
    assert.deepEqual(r.calls, []);
    assert.match(r.stderr, /observe-only/);
  }
});

test("all workflow triggers share one read-only observer with no PAT or apply input", () => {
  const src = readFileSync(workflow, "utf8");
  assert.match(src, /\bworkflow_dispatch:\s*\n/);
  assert.match(src, /\bschedule:/);
  assert.match(src, /\bworkflow_run:/);
  assert.match(src, /\bcheck_suite:/);
  assert.match(src, /permissions:\s*\n  contents: read\n  pull-requests: read\n  checks: read\n  actions: read/);
  assert.match(src, /persist-credentials: false/);
  assert.match(src, /GH_TOKEN: \$\{\{ github.token \}\}/);
  assert.deepEqual(src.match(/^\s+run:.*$/gm), ["        run: node .github/scripts/merge-queue.mjs"]);
  assert.doesNotMatch(src, /\bwrite\b|MERGE_QUEUE_TOKEN|secrets\.|--apply|\binputs:/);
});
