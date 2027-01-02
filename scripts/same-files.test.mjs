import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { testedBy } from "../.github/scripts/same-files.mjs";
import { runnable } from "./testing/stand-in.mjs";

const root = fileURLToPath(new URL("../", import.meta.url)), script = join(root, ".github/scripts/same-files.mjs"), ci = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
const repository = "fixture/repo", now = Date.parse("2027-01-03T12:00:00Z");
const passed = { event: "workflow_dispatch", status: "completed", conclusion: "success", head_repository: { full_name: repository }, head_commit: { tree_id: "tree" }, created_at: "2027-01-03T09:00:00Z", html_url: "https://github.invalid/runs/1" };

test("only a whole run that passed in this repository, by hand and not long ago, stands for the same files", () => {
  const found = (change = {}) => testedBy("tree", [{ ...passed, head_commit: { tree_id: "other" } }, { ...passed, ...change }], { repository, now })?.html_url;
  assert.equal(found(), passed.html_url);
  assert.equal(found({ created_at: "2026-12-31T12:01:00Z" }), passed.html_url);
  for (const change of [{ event: "pull_request" }, { event: "push" }, { conclusion: "failure" }, { status: "in_progress", conclusion: null }, { head_repository: { full_name: "somebody/repo" } }, { head_repository: null },
    { head_commit: { tree_id: "another" } }, { head_commit: null }, { created_at: "2026-12-31T11:59:00Z" }]) assert.equal(found(change), undefined, JSON.stringify(change));
});

test("says the run to the workflow, and nothing when there is none or GitHub does not answer", () => {
  const folder = mkdtempSync(join(tmpdir(), "solum-same-files-")), output = join(folder, "output");
  try {
    const tree = execFileSync("git", ["rev-parse", "HEAD^{tree}"], { cwd: root, encoding: "utf8" }).trim();
    // It knows only the runs of this workflow. Those of another one have not tested these files.
    const asked = `repos/${repository}/actions/workflows/ci.yml/runs?event=workflow_dispatch&status=success&per_page=100`;
    const say = (body) => {
      runnable(join(folder, "gh"), `#!${process.execPath}\nif (process.argv.slice(2).join(" ") !== ${JSON.stringify("api " + asked)}) process.exit(1);\n${body}`); rmSync(output, { force: true });
      const { status } = spawnSync(process.execPath, [script], { cwd: root, encoding: "utf8", env: { ...process.env, PATH: folder + delimiter + process.env.PATH, GITHUB_REPOSITORY: repository, GITHUB_OUTPUT: output } });
      return [status, readFileSync(output, "utf8")];
    };
    const runs = (id) => `console.log(JSON.stringify({ workflow_runs: [${JSON.stringify({ ...passed, head_commit: { tree_id: id }, created_at: new Date().toISOString() })}] }))`;
    assert.deepEqual(say(runs(tree)), [0, `tested=${passed.html_url}\n`]);
    assert.deepEqual(say(runs("0".repeat(40))), [0, "tested=\n"]);
    assert.deepEqual(say("process.exit(1)"), [0, "tested=\n"]);
  } finally { rmSync(folder, { recursive: true, force: true, maxRetries: 10 }); }
});

test("every job that tests something is left out for the same files, and a manual run leaves none out", () => {
  const jobs = Object.fromEntries([...ci.slice(ci.indexOf("\njobs:\n")).matchAll(/^ {2}([\w-]+):\n((?: {4}.*\n|\n)*)/gm)].map(([, name, body]) => [name, body]));
  assert.deepEqual(Object.keys(jobs), ["changes", "linux", "layout", "setup", "website", "phone", "rust", "windows-launcher", "macos", "windows", "required"]);
  for (const [name, body] of Object.entries(jobs)) if (name !== "changes" && name !== "required") {
    assert.match(body, /^ {4}needs: changes$/m, name); assert.match(body, /^ {4}if: \$\{\{ !needs\.changes\.outputs\.tested(?: && [^}]+)? \}\}$/m, name);
  }
  assert.match(jobs.changes, /- id: same\n.*\n {8}if: github\.event_name != 'workflow_dispatch'\n/);
  assert.match(jobs.changes, /run: node --test scripts\/same-files\.test\.mjs\n {6}- id: same\n/);
  assert.match(jobs.changes, /^ {6}tested: \$\{\{ steps\.same\.outputs\.tested \}\}$/m);
  assert.match(jobs.required, /^ {10}TESTED: \$\{\{ needs\.changes\.outputs\.tested \}\}$/m);
  assert.match(jobs.changes, /^ {4}permissions:\n {6}contents: read\n {6}actions: read$/m);
});

test("the required check takes the earlier run only when this one could look for it", { skip: process.platform === "win32" }, () => {
  const body = ci.slice(ci.indexOf("\n  required:")), run = body.slice(body.indexOf("run: |\n") + 7).split("\n").map((line) => line.slice(10)).join("\n");
  const says = (env) => spawnSync("bash", ["-c", run], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } }).status;
  const all = (result) => Object.fromEntries(["LINUX", "WEBSITE", "PHONE", "RUST", "MACOS", "WINDOWS"].map((job) => [job, result]));
  assert.equal(says({ CHANGES: "success", ...all("skipped"), NATIVE: "true", TESTED: passed.html_url }), 0);
  assert.notEqual(says({ CHANGES: "failure", ...all("skipped"), NATIVE: "", TESTED: passed.html_url }), 0);
  assert.notEqual(says({ CHANGES: "success", ...all("skipped"), NATIVE: "true", TESTED: "" }), 0);
  assert.equal(says({ CHANGES: "success", ...all("success"), NATIVE: "true", TESTED: "" }), 0);
  for (const job of ["LINUX", "WEBSITE", "PHONE", "RUST", "MACOS", "WINDOWS"]) assert.notEqual(says({ CHANGES: "success", ...all("success"), [job]: "failure", NATIVE: "true", TESTED: "" }), 0, job);
});
