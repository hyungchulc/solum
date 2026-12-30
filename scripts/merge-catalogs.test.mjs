import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { mergeEntries, parseCatalog, rowsOf, settleRow } from "./merge-catalogs.mjs";

const script = fileURLToPath(new URL("./merge-catalogs.mjs", import.meta.url));
const FOLDER = "apps/desktop/src/i18n/locales", LANGUAGES = ["en", "ko", "ja"];
const KEYS = Array.from({ length: 40 }, (_, i) => `Text ${i}`);

/** A repository of its own with the three catalogs on `main`, and a few verbs for it. */
function repository(t) {
  const root = mkdtempSync(join(tmpdir(), "solum-catalogs-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.invalid", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.invalid" };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[name];
  const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] });
  const file = (language) => join(root, FOLDER, `${language}.ts`);
  const read = (language) => readFileSync(file(language), "utf8");
  const repo = {
    git, read,
    write: (language, text) => writeFileSync(file(language), text),
    edit: (change, languages = LANGUAGES) => { for (const language of languages) writeFileSync(file(language), change(read(language), language)); },
    /** Adds rows at the end of the three files, as everybody does. */
    add: (...keys) => repo.edit((text, language) => text.replace(/^\} /m, `${keys.map((key) => `  "${key}": "${key} ${language}",\n`).join("")}} `)),
    commit: (message) => git("commit", "-qam", message),
    branch: (name, from = "main") => git("checkout", "-q", "-b", name, from),
    /** Merges, and says whether git left conflicts. */
    merge: (ref) => spawnSync("git", ["-C", root, "merge", "--no-edit", ref], { encoding: "utf8", env }).status !== 0,
    run: (...args) => spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8", env }),
    keys: (language) => [...parseCatalog(read(language), language).entries.keys()].filter((key) => key.startsWith("\"")).map((key) => JSON.parse(key)),
    unmerged: () => git("diff", "--name-only", "--diff-filter=U").split("\n").filter(Boolean).map((path) => path.slice(FOLDER.length + 1)),
  };
  git("init", "-q", "-b", "main");
  mkdirSync(join(root, FOLDER), { recursive: true });
  for (const language of LANGUAGES) {
    const head = language === "en" ? "export const en = {" : `import type { MessageKey } from './en'\n\nexport const ${language} = {`;
    const foot = language === "en" ? "} as const\nexport type MessageKey = keyof typeof en\n" : "} satisfies Record<MessageKey, string>\n";
    repo.write(language, `${head}\n${KEYS.map((key) => `  "${key}": "${key} ${language}",\n`).join("")}${foot}`);
  }
  git("add", ".");
  git("commit", "-qm", "Catalogs");
  return repo;
}
const base = ["--base", "main"];

test("rows that two branches added at the end are all kept, and the merge is ready to commit", (t) => {
  const repo = repository(t);
  repo.branch("one"); repo.add("From one", "Also from one"); repo.commit("one");
  repo.git("checkout", "-q", "main"); repo.add("From two"); repo.commit("two");
  repo.git("checkout", "-q", "one");
  assert.ok(repo.merge("main"), "this is the conflict that the script is for");

  const done = repo.run(...base);
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.stdout, /en\.ts: 2 new line\(s\) of one after "Text \d+"/);
  assert.match(done.stdout, /the same 43 keys/);
  assert.deepEqual(repo.unmerged(), []);
  repo.git("commit", "-qm", "Merge main");
  for (const language of LANGUAGES) assert.deepEqual(repo.keys(language).sort(), [...KEYS, "From one", "Also from one", "From two"].sort());
  // Compared with main it is one block of new rows and nothing else.
  assert.equal(repo.git("diff", "--numstat", "main").replaceAll(`${FOLDER}/`, ""), "2\t0\ten.ts\n2\t0\tja.ts\n2\t0\tko.ts\n");
});

test("branches with their rows in their own places merge one after the other without a conflict", (t) => {
  const repo = repository(t);
  for (const name of ["one", "two", "three"]) {
    repo.branch(name); repo.add(`From ${name}`);
    const placed = repo.run("--place", ...base);
    assert.equal(placed.status, 0, placed.stderr);
    const before = repo.read("ko");
    assert.ok(!before.endsWith(`"From ${name} ko",\n} satisfies Record<MessageKey, string>\n`), "not at the end");
    assert.equal(repo.run("--place", ...base).status, 0);
    assert.equal(repo.read("ko"), before, "a second time changes nothing");
    repo.commit(name);
  }
  repo.git("checkout", "-q", "main"); repo.add("At the end"); repo.commit("at the end");
  for (const name of ["one", "two", "three"]) assert.ok(!repo.merge(name), name);
  assert.equal(repo.keys("ja").length, KEYS.length + 4);
});

test("a row that both sides changed differently is named and stays marked until somebody chooses", (t) => {
  const repo = repository(t);
  repo.branch("one"); repo.edit((text) => text.replace("Text 5 ko", "Fünf"), ["ko"]); repo.add("From one"); repo.commit("one");
  repo.git("checkout", "-q", "main"); repo.edit((text) => text.replace("Text 5 ko", "Cinq"), ["ko"]); repo.add("From two"); repo.commit("two");
  repo.git("checkout", "-q", "one"); repo.merge("main");

  const asked = repo.run(...base);
  assert.equal(asked.status, 1);
  assert.match(asked.stderr, /^ko\.ts: "Text 5" was changed on both sides/m);
  assert.doesNotMatch(asked.stderr, /en\.ts|ja\.ts/);
  assert.match(repo.read("ko"), /<<<<<<< HEAD\n {2}"Text 5": "Fünf",\n=======\n {2}"Text 5": "Cinq",\n>>>>>>> MERGE_HEAD\n/);
  assert.equal(repo.read("ko").match(/<<<<<<</g).length, 1, "only this row is left");
  assert.ok(repo.unmerged().includes("ko.ts"), "git does not commit it either");
  assert.equal(repo.run(...base).status, 1, "asking again chooses nothing");

  // A text of neither side is a choice too, and running it again keeps it.
  repo.write("ko", repo.read("ko").replace(/<<<<<<< HEAD\n[^]*>>>>>>> MERGE_HEAD\n/, "  \"Text 5\": \"다섯\",\n"));
  const done = repo.run(...base);
  assert.equal(done.status, 0, done.stderr);
  assert.match(repo.read("ko"), /"Text 5": "다섯"/);
  assert.deepEqual(repo.unmerged(), []);
  assert.ok(["From one", "From two"].every((key) => repo.keys("ko").includes(key)));
});

test("a row that one side took out goes, and a change on one side counts", (t) => {
  const repo = repository(t);
  const drop = (n) => (text) => text.replace(new RegExp(`^ {2}"Text ${n}": .*\\n`, "m"), "");
  repo.branch("one"); repo.edit(drop(3)); repo.edit(drop(20)); repo.edit((text) => text.replace(/Text 7 (en|ko|ja)/, "Seven $1").replace(/Text 9 (en|ko|ja)/, "Nine $1")); repo.add("From one"); repo.commit("one");
  repo.git("checkout", "-q", "main"); repo.edit(drop(4)); repo.edit(drop(9)); repo.edit((text) => text.replace(/Text 8 (en|ko|ja)/, "Eight $1").replace(/Text 20 (en|ko|ja)/, "Twenty $1")); repo.add("From two"); repo.commit("two");
  repo.git("checkout", "-q", "one"); repo.merge("main");

  const done = repo.run(...base);
  assert.equal(done.status, 0, done.stderr);
  for (const language of LANGUAGES) {
    for (const n of [3, 4, 9, 20]) assert.ok(!repo.keys(language).includes(`Text ${n}`), `Text ${n}`);
    assert.match(repo.read(language), new RegExp(`"Text 7": "Seven ${language}"[^]*"Text 8": "Eight ${language}"`));
    // A change that went with its row is said, whichever side made it.
    for (const n of [9, 20]) assert.match(done.stdout, new RegExp(`${language}\\.ts: "Text ${n}" is gone, one side took it out`));
  }
  assert.doesNotMatch(done.stdout, /"Text [34]" is gone/);
});

test("a key that is not in all three languages is an error, and nothing is staged", (t) => {
  const repo = repository(t);
  repo.branch("one"); repo.add("From one"); repo.edit((text) => text.replace(/^ {2}"From one".*\n/m, ""), ["ja"]); repo.commit("one");
  repo.git("checkout", "-q", "main"); repo.add("From two"); repo.commit("two");
  repo.git("checkout", "-q", "one"); repo.merge("main");
  const found = repo.run(...base);
  assert.equal(found.status, 1);
  assert.equal(found.stderr, "\"From one\" is not in ja.ts\n");
  assert.ok(repo.unmerged().includes("en.ts"));
});

test("what somebody typed while markers are left is not lost", (t) => {
  const repo = repository(t);
  repo.branch("one"); repo.add("From one"); repo.commit("one");
  repo.git("checkout", "-q", "main"); repo.add("From two"); repo.commit("two");
  repo.git("checkout", "-q", "one"); repo.merge("main");
  repo.edit((text) => text.replace("Text 2 en", "Typed by hand"), ["en"]);
  const before = LANGUAGES.map(repo.read);
  const refused = repo.run(...base);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /en\.ts: it has conflict markers, and also "Text 2" with a text that is on neither side/);
  assert.deepEqual(LANGUAGES.map(repo.read), before);
});

test("comments, a line with two rows and a brace behind the last row stay readable and are kept", (t) => {
  const repo = repository(t);
  repo.edit((text) => text.replace(/,\n {2}"Text 11"/, ",  \"Text 11\"").replace("  \"Text 30\"", "  // a group\n  \"Text 30\""));
  repo.commit("odd lines");
  repo.branch("one"); repo.edit((text) => text.replace(/^\} /m, "  // mine\n  \"From one\": \"1\",} ")); repo.commit("one");
  repo.git("checkout", "-q", "main"); repo.edit((text) => text.replace(/Text 11 (en|ko|ja)/, "Eleven $1")); repo.add("From two"); repo.commit("two");
  repo.git("checkout", "-q", "one"); repo.merge("main");
  const done = repo.run(...base);
  assert.equal(done.status, 0, done.stderr);
  for (const language of LANGUAGES) {
    assert.match(repo.read(language), new RegExp(`"Text 10": "Text 10 ${language}", {2}"Text 11": "Eleven ${language}",\\n`));
    assert.match(repo.read(language), /\n {2}\/\/ a group\n {2}"Text 30"/);
    assert.match(repo.read(language), /\n {2}\/\/ mine\n {2}"From one": "1",\n/);
  }
  assert.equal(repo.git("diff", "--numstat", "main", "--", `${FOLDER}/en.ts`).split("\t").slice(0, 2).join(" "), "2 0");
});

test("a line that it cannot read, or a key with two texts, stops it before it writes", (t) => {
  const repo = repository(t);
  repo.branch("one"); repo.add("From one"); repo.edit((text) => text.replace("\"From one\": ", "\"From one\":\n    "), ["ko"]);
  const before = LANGUAGES.map(repo.read);
  const broken = repo.run("--place", ...base);
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /ko\.ts: line 44 has no whole row: "From one":/);
  assert.deepEqual(LANGUAGES.map(repo.read), before);

  repo.git("checkout", "-q", "--", "."); repo.edit((text) => text.replace(/^\} /m, "  \"Text 1\": \"another\",\n} "), ["ja"]);
  const twice = repo.run("--place", ...base);
  assert.equal(twice.status, 1);
  assert.match(twice.stderr, /ja\.ts: "Text 1" is in it twice, with different texts/);
});

test("--place is for outside of a merge, and only there", (t) => {
  const repo = repository(t);
  assert.match(repo.run(...base).stderr, /no merge is in progress/);
  assert.equal(repo.run("--place").status, 2, "there is no origin/main here");
  assert.equal(repo.run("--base").status, 2);
  assert.equal(repo.run("--help").status, 0);
  repo.branch("one"); repo.add("From one"); repo.commit("one");
  repo.git("checkout", "-q", "main"); repo.add("From two"); repo.commit("two");
  repo.git("checkout", "-q", "one"); repo.merge("main");
  const inMerge = repo.run("--place", ...base);
  assert.equal(inMerge.status, 2);
  assert.match(inMerge.stderr, /a merge is in progress/);
  repo.git("merge", "--abort");
  repo.git("checkout", "-q", "--detach");
  assert.match(repo.run("--place", ...base).stderr, /name one with --branch/);
  assert.equal(repo.run("--place", "--branch", "one", ...base).status, 0);
});

test("--place on a branch that is behind main takes nothing from main and drops nothing of it", (t) => {
  const repo = repository(t);
  repo.branch("one"); repo.add("From one"); repo.commit("one");
  repo.git("checkout", "-q", "main"); repo.add("From two"); repo.commit("two");
  repo.git("checkout", "-q", "one");
  assert.equal(repo.run("--place", ...base).status, 0);
  repo.commit("placed");
  assert.ok(!repo.keys("en").includes("From two"));
  assert.ok(!repo.merge("main"), "and then main merges without a conflict");
  assert.ok(repo.keys("en").includes("From two") && repo.keys("en").includes("From one"));
});

test("with two bases that lead to different ends, neither is chosen", () => {
  const side = (text) => new Map([["\"a\"", text]]);
  assert.deepEqual(mergeEntries([side("1"), side("2")], side("1"), side("2")).both, ["\"a\""]);
  assert.deepEqual(mergeEntries([side("1"), side("1")], side("1"), side("2")).entries.get("\"a\""), "2");
});

test("one row of a merge", () => {
  assert.equal(settleRow("a", "a", "b"), "b");
  assert.equal(settleRow("a", "b", "a"), "b");
  assert.equal(settleRow("a", "b", "b"), "b");
  assert.equal(settleRow("a", undefined, "b"), undefined);
  assert.equal(settleRow("a", "b", undefined), undefined);
  assert.equal(settleRow(undefined, "a", undefined), "a");
  assert.equal(settleRow(undefined, undefined, "a"), "a");
  assert.deepEqual(settleRow(undefined, "a", "b"), { ours: "a", theirs: "b" });
  assert.deepEqual(rowsOf("  \"a \\\" b\": \"c: \\\"d\\\", e\""), [["\"a \\\" b\"", "  \"a \\\" b\": \"c: \\\"d\\\", e\","]]);
  assert.deepEqual(rowsOf("  \"a\": \"b\", \"c\": \"d\", // why").map(([key]) => key), ["\"a\"", "\"c\""]);
  assert.deepEqual(rowsOf("  a: 'b',"), []);
  // TypeScript takes both spellings for one key, so two branches that add one each have the same row.
  assert.deepEqual(rowsOf("  \"Wait\\u2026\": \"a\",")[0][0], rowsOf("  \"Wait…\": \"a\",")[0][0]);
});

test("the catalogs of this repository can be read, and AGENTS.md names the script", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  for (const language of LANGUAGES) assert.ok(parseCatalog(readFileSync(join(root, FOLDER, `${language}.ts`), "utf8"), language).entries.size > 1000);
  assert.match(readFileSync(join(root, "AGENTS.md"), "utf8"), /node scripts\/merge-catalogs\.mjs --place/);
});
