import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { HOT_FILES, checkBody, globToRegExp, groupPrsByHotFile, matchHotFiles, parseHotFileLines, prBoard, summarizePr, templateLines } from "./hot-files.mjs";
import { runnable } from "./testing/stand-in.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFileSync(join(root, path), "utf8");
const script = fileURLToPath(new URL("./hot-files.mjs", import.meta.url));
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
const tracked = execFileSync("git", ["-C", root, "ls-files"], { encoding: "utf8" }).split("\n").filter(Boolean);

test("every hot file pattern matches a tracked file, and every guard test exists", () => {
  for (const group of HOT_FILES) {
    for (const pattern of group.paths) {
      const regex = globToRegExp(pattern);
      assert.ok(tracked.some((path) => regex.test(path)), `${group.id}: ${pattern} matches no file in the repository`);
    }
    for (const guard of group.tests) {
      assert.ok(existsSync(join(root, guard)), `${group.id}: guard test ${guard} does not exist`);
    }
  }
  assert.equal(new Set(HOT_FILES.map((group) => group.id)).size, HOT_FILES.length, "group ids are unique");
});

test("AGENTS.md names every hot group with its files, owner and guard test, and the claim convention", () => {
  const agents = read("AGENTS.md");
  for (const group of HOT_FILES) {
    assert.ok(agents.includes(`\`${group.id}\``), `AGENTS.md: group ${group.id}`);
    for (const path of group.paths) assert.ok(agents.includes(`\`${path}\``), `AGENTS.md: ${path}`);
    assert.ok(agents.includes(group.owner), `AGENTS.md: owner of ${group.id} (${group.owner})`);
    for (const guard of group.tests) assert.ok(agents.includes(`\`${guard}\``), `AGENTS.md: guard test ${guard}`);
  }
  assert.match(agents, /claim: <branch> \/ #<issue>/);
  assert.match(agents, /release: <branch> \/ #<issue>/);
  assert.match(agents, /scripts\/hot-files\.mjs/);
});

test("no hot group still names the closed #385 lane, and the owner points at the open-PR board", () => {
  const agents = read("AGENTS.md");
  const source = read("scripts/hot-files.mjs");
  assert.doesNotMatch(agents, /#385's lane while #385 is open/);
  assert.doesNotMatch(source, /#385's lane while #385 is open/);
  assert.match(agents, /`#385` merged on 12-30 \(`8a4efe1b`\)/);

  const milestone = HOT_FILES.filter((group) => group.id !== "core-exports").map((group) => group.owner);
  assert.equal(new Set(milestone).size, 1, "the six groups #385 held share one owner rule");
  assert.match(milestone[0], /^one owner per milestone named on the issue — /);
  assert.match(milestone[0], /#385 merged \(8a4efe1b\)/);
  assert.match(milestone[0], /node scripts\/hot-files\.mjs --open/);
  assert.ok(agents.includes(milestone[0]), "AGENTS.md states the current owner rule for those six groups");

  const listed = run("--files", "packages/core/src/db/oneDb.ts");
  assert.equal(listed.status, 0, listed.stderr);
  assert.ok(listed.stdout.includes(`  owner: ${milestone[0]}`));
  assert.doesNotMatch(listed.stdout, /#385's lane/);

  const board = prBoard([summarizePr({ number: 101, title: "Add a column", files: [{ path: "apps/desktop/src/i18n/locales/en.ts" }], body: "" })]);
  assert.ok(board.includes(`  owner: ${milestone[0]}`));
  assert.doesNotMatch(board, /#385's lane/);
});

test("the PR template and the review flow point at the hot-file rules", () => {
  const template = read(".github/pull_request_template.md");
  assert.match(template, /^## Hot files$/m);
  assert.match(template, /scripts\/hot-files\.mjs --body/);
  assert.match(read("docs/review-flow.md"), /AGENTS\.md/);
  assert.match(read("docs/review-flow.md"), /scripts\/hot-files\.mjs/);
});

test("the matcher reports the groups of the paths it is given, and leaves the rest alone", () => {
  const hits = matchHotFiles([
    "packages/core/src/sync/contents.ts",
    "README.md",
    "apps/desktop/src/i18n/locales/ko.ts",
    "packages/core/src/db/index.ts",
  ]);
  assert.deepEqual(hits.map((hit) => hit.id), ["decision-tables", "locale-catalogs"]);
  assert.deepEqual(hits[0].matched, ["packages/core/src/sync/contents.ts"]);
  assert.deepEqual(hits[1].matched, ["apps/desktop/src/i18n/locales/ko.ts"]);
  // A domain barrel is the domain lane's own file, never the shared root list.
  assert.deepEqual(matchHotFiles(["packages/core/src/db/index.ts"]), []);
  assert.deepEqual(matchHotFiles([]), []);
  assert.deepEqual(matchHotFiles(["./packages/daemon/src/app.ts"]).map((hit) => hit.id), ["daemon-app"]);
});

test("the PR body check wants one line per touched group, with a named owner and an existing test", () => {
  const touched = matchHotFiles(["packages/core/src/db/oneDb.ts"]);
  assert.equal(touched.length, 1);
  const good = "- db-schema: owner @hyungchulc; test packages/core/src/db/oneDb.test.ts";
  assert.deepEqual(checkBody(touched, `## Hot files\n\n${good}\n`), []);
  // Backticks, a star bullet, CRLF and lines for other groups are accepted.
  assert.deepEqual(checkBody(touched, "## Hot files\r\n\r\n* `db-schema`: owner aria lane; test `packages/core/src/db/oneDb.test.ts`\r\n- locale-catalogs: owner @x; test apps/desktop/src/i18n/i18n.test.ts\r\n"), []);
  assert.match(checkBody(touched, "## Hot files\n\nnone\n").join("\n"), /no "db-schema" line/);
  assert.match(checkBody(touched, "- db-schema: owner <who agreed>; test packages/core/src/db/oneDb.test.ts").join("\n"), /name who agreed/);
  assert.match(checkBody(touched, "- db-schema: owner TBD; test packages/core/src/db/oneDb.test.ts").join("\n"), /name who agreed/);
  assert.match(checkBody(touched, "- db-schema: owner @hyungchulc; test packages/core/src/db/oneDb.test.ts, packages/core/src/db/nope.test.ts").join("\n"), /nope\.test\.ts does not exist/);
  assert.deepEqual(parseHotFileLines(good).get("db-schema"), { owner: "@hyungchulc", tests: ["packages/core/src/db/oneDb.test.ts"] });
  assert.match(templateLines(touched), /^- db-schema: owner <who agreed>; test packages\/core\/src\/db\/oneDb\.test\.ts$/m);
  assert.equal(templateLines([]), "## Hot files\n\nnone");
});

test("the CLI lists touched hot files, prints the template, and checks a PR body file", () => {
  const list = run("--files", "packages/core/src/db/oneDb.ts,README.md");
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /^db-schema — /m);
  assert.match(list.stdout, /PR body: - db-schema: owner <who agreed>; test packages\/core\/src\/db\/oneDb\.test\.ts/);

  const none = run("--files", "README.md");
  assert.equal(none.status, 0, none.stderr);
  assert.match(none.stdout, /No hot files touched/);

  const template = run("--files", "packages/core/src/db/oneDb.ts", "--template");
  assert.equal(template.status, 0, template.stderr);
  assert.match(template.stdout, /^## Hot files$/m);
  assert.match(template.stdout, /^- db-schema: owner <who agreed>; test /m);

  const json = run("--files", "apps/desktop/src/i18n/locales/en.ts", "--json");
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout).touched.map((hit) => hit.id), ["locale-catalogs"]);

  const dir = mkdtempSync(join(tmpdir(), "solum-hot-files-"));
  try {
    const body = join(dir, "body.md");
    writeFileSync(body, "## Hot files\n\n- db-schema: owner @hyungchulc; test packages/core/src/db/oneDb.test.ts\n");
    const ok = run("--files", "packages/core/src/db/oneDb.ts", "--body", body);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /PR body check: ok/);

    writeFileSync(body, "## What\n\nno hot file line\n");
    const bad = run("--files", "packages/core/src/db/oneDb.ts", "--body", body);
    assert.equal(bad.status, 1, bad.stdout + bad.stderr);
    assert.match(bad.stdout, /no "db-schema" line/);

    const missing = run("--files", "packages/core/src/db/oneDb.ts", "--body", join(dir, "absent.md"));
    assert.equal(missing.status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
  }

  assert.equal(run("--unknown").status, 2);
  assert.match(run("--help").stdout, /--body <file>/);
});

test("a PR summary names its hot groups and body problems, and the board flags two PRs in one group", () => {
  const one = summarizePr({
    number: 101, title: "Add a column", url: "https://example.invalid/101", state: "OPEN", isDraft: false,
    files: [{ path: "packages/core/src/sync/contents.ts" }, { path: "README.md" }],
    body: "## Hot files\n\n- decision-tables: owner @lane-a; test packages/core/src/sync/contents.test.ts\n",
  });
  assert.deepEqual(one.touched.map((hit) => hit.id), ["decision-tables"]);
  assert.deepEqual(one.touched[0].matched, ["packages/core/src/sync/contents.ts"]);
  assert.deepEqual(one.problems, []);

  const two = summarizePr({
    number: 102, title: "Rota table", url: "https://example.invalid/102", state: "OPEN", isDraft: true,
    files: [{ path: "packages/core/src/transfer/exportTables.ts" }, { path: "apps/desktop/src/i18n/locales/ko.ts" }],
    body: "## What\n\nno hot file line\n",
  });
  assert.deepEqual(two.touched.map((hit) => hit.id), ["decision-tables", "locale-catalogs"]);
  assert.equal(two.problems.length, 2);
  assert.match(two.problems[0], /no "decision-tables" line/);

  const groups = groupPrsByHotFile([one, two]);
  assert.deepEqual(groups.map((group) => [group.id, group.prs.map((entry) => entry.number), group.overlap]), [
    ["decision-tables", [101, 102], true],
    ["locale-catalogs", [102], false],
  ]);
  assert.deepEqual(groups[0].prs[0].files, ["packages/core/src/sync/contents.ts"]);
  assert.deepEqual(groups[0].prs[1].files, ["packages/core/src/transfer/exportTables.ts"]);

  const board = prBoard([one, two]);
  assert.match(board, /^Hot files across 2 PR\(s\)/m);
  assert.match(board, /^decision-tables — /m);
  assert.match(board, /^  #101  Add a column  \[body check: ok\]$/m);
  assert.match(board, /^  #102  Rota table  \[draft; body check: 2 problem\(s\)\]$/m);
  assert.match(board, /^  OVERLAP: 2 PRs touch decision-tables \(#101, #102\)/m);
  assert.match(board, /^locale-catalogs — /m);
  assert.doesNotMatch(board, /OVERLAP.*locale-catalogs/);
  assert.match(board, /^PR body problems:\n  #102 Rota table — 2 problem\(s\)$/m);
  assert.equal(board.split('no "decision-tables" line').length - 1, 1);
});

test("the board lists PRs that touch no hot file, and handles an empty list", () => {
  const clean = summarizePr({ number: 103, title: "Docs only", files: [{ path: "README.md" }], body: "" });
  assert.deepEqual(clean.touched, []);
  assert.equal(prBoard([clean]), "No hot files touched by 1 PR(s) (see AGENTS.md): #103 Docs only");
  assert.equal(prBoard([]), "No pull requests found.");
  const board = prBoard([clean, summarizePr({ number: 104, title: "Fix schema", files: [{ path: "packages/core/src/db/oneDb.ts" }], body: "" })]);
  assert.match(board, /^db-schema — /m);
  assert.match(board, /^No hot files touched: #103 Docs only$/m);
});

test("the CLI reads one PR or every open PR through gh (read-only) and flags an overlap", () => {
  const dir = mkdtempSync(join(tmpdir(), "solum-hot-files-gh-"));
  try {
    const fixtures = join(dir, "fixtures.json");
    const calls = join(dir, "calls.log");
    const pr101 = {
      number: 101, title: "Add a column", url: "https://example.invalid/101", state: "OPEN", isDraft: false,
      files: [{ path: "packages/core/src/sync/contents.ts" }, { path: "README.md" }],
      body: "## Hot files\n\n- decision-tables: owner @lane-a; test packages/core/src/sync/contents.test.ts\n",
    };
    const pr102 = {
      number: 102, title: "Rota table", url: "https://example.invalid/102", state: "OPEN", isDraft: false,
      files: [{ path: "packages/core/src/transfer/exportTables.ts" }],
      body: "## Hot files\n\nnone\n",
    };
    const pr103 = { number: 103, title: "Docs only", url: "https://example.invalid/103", state: "OPEN", isDraft: true, files: [{ path: "README.md" }], body: "" };
    writeFileSync(fixtures, JSON.stringify({ view: { 101: pr101, 102: pr102 }, list: [pr102, pr101, pr103] }));
    const fake = `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_GH_CALLS, JSON.stringify(args) + "\\n");
const data = JSON.parse(fs.readFileSync(process.env.FAKE_GH_FIXTURES, "utf8"));
if (args[0] === "pr" && args[1] === "view") {
  const pr = data.view[args[2]];
  if (!pr) { console.error("no such pull request"); process.exit(1); }
  process.stdout.write(JSON.stringify(pr));
} else if (args[0] === "pr" && args[1] === "list") {
  process.stdout.write(JSON.stringify(data.list));
} else { console.error("unexpected gh call: " + args.join(" ")); process.exit(1); }
`;
    runnable(join(dir, "gh"), fake);
    const runGh = (...args) => {
      writeFileSync(calls, "");
      const result = spawnSync(process.execPath, [script, ...args], {
        encoding: "utf8",
        env: { ...process.env, PATH: dir, FAKE_GH_FIXTURES: fixtures, FAKE_GH_CALLS: calls },
      });
      const logged = readFileSync(calls, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
      return { ...result, calls: logged };
    };

    const one = runGh("--pr", "101");
    assert.equal(one.status, 0, one.stdout + one.stderr);
    assert.match(one.stdout, /^Hot files across 1 PR\(s\)/m);
    assert.match(one.stdout, /^  #101  Add a column  \[body check: ok\]$/m);
    assert.doesNotMatch(one.stdout, /OVERLAP/);
    assert.deepEqual(one.calls, [["pr", "view", "101", "--json", "number,title,url,state,isDraft,files,body"]]);

    const both = runGh("--pr", "101,102");
    assert.equal(both.status, 1, both.stdout + both.stderr);
    assert.match(both.stdout, /^  OVERLAP: 2 PRs touch decision-tables \(#101, #102\)/m);
    assert.match(both.stdout, /body check: 1 problem\(s\)/);
    assert.match(both.stdout, /^PR body problems:$/m);
    assert.match(both.stdout, /no "decision-tables" line/);
    assert.deepEqual(both.calls.map((args) => [args[0], args[1], args[2]]), [["pr", "view", "101"], ["pr", "view", "102"]]);

    const json = runGh("--pr", "101", "--pr", "102", "--json");
    assert.equal(json.status, 1, json.stdout + json.stderr);
    const parsed = JSON.parse(json.stdout);
    assert.deepEqual(parsed.prs.map((pr) => pr.number), [101, 102]);
    assert.deepEqual(parsed.prs[0].touched.map((hit) => [hit.id, hit.files]), [["decision-tables", ["packages/core/src/sync/contents.ts"]]]);
    assert.equal(parsed.prs[1].problems.length, 1);
    assert.deepEqual(parsed.groups.map((group) => [group.id, group.overlap, group.prs.map((entry) => entry.number)]), [["decision-tables", true, [101, 102]]]);
    assert.deepEqual(parsed.groups[0].prs[0], { number: 101, files: ["packages/core/src/sync/contents.ts"] });

    const open = runGh("--open");
    assert.equal(open.status, 0, open.stdout + open.stderr);
    assert.match(open.stdout, /^Hot files across 3 PR\(s\)/m);
    assert.match(open.stdout, /#101  Add a column/);
    assert.match(open.stdout, /#102  Rota table/);
    assert.match(open.stdout, /^No hot files touched: #103 Docs only \[draft\]$/m);
    assert.match(open.stdout, /body check: 1 problem\(s\)/);
    assert.doesNotMatch(open.stdout, /PR body problems:/);
    assert.deepEqual(open.calls, [["pr", "list", "--state", "open", "--limit", "200", "--json", "number,title,url,state,isDraft,files,body"]]);

    const openJson = runGh("--open", "--json");
    assert.equal(openJson.status, 0, openJson.stdout + openJson.stderr);
    assert.deepEqual(JSON.parse(openJson.stdout).prs.map((pr) => pr.number), [101, 102, 103]);

    const missing = runGh("--pr", "999");
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /Could not read the pull request\(s\) with gh/);

    assert.equal(runGh("--pr", "101", "--files", "README.md").status, 2);
    assert.equal(runGh("--pr", "x").status, 2);
    assert.equal(runGh("--pr", "101", "--open").status, 2);
    assert.match(runGh("--help").stdout, /--pr <number>/);
    assert.match(runGh("--help").stdout, /--open/);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
  }
});
