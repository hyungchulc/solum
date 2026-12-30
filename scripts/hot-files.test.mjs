import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { HOT_FILES, checkBody, globToRegExp, matchHotFiles, parseHotFileLines, templateLines } from "./hot-files.mjs";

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
    rmSync(dir, { recursive: true, force: true });
  }

  assert.equal(run("--unknown").status, 2);
  assert.match(run("--help").stdout, /--body <file>/);
});
