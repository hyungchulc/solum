// For tests. Does with files what those commands of `forest` 1.0.0b6 do that a pass uses, and prints what they print.
// A page with BROKEN in it fails the check, and one with WRONG the lint. What it was asked is in the file `commands` beside it.
const fs = require("node:fs"), path = require("node:path"), args = process.argv.slice(2), dir = __dirname;
const of = (name) => args.find((arg) => arg.startsWith("--" + name + "="))?.slice(name.length + 3), root = of("root") ?? args[args.indexOf("--root") + 1], json = args.includes("--json");
fs.appendFileSync(dir + "/commands", JSON.stringify(args) + "\n");
const say = (value, code = 0) => { console.log(typeof value === "string" ? value : JSON.stringify(value)); process.exit(code); };
if (args[0] === "guide") say("THE GUIDE");
if (!fs.existsSync(root + "/forest.toml")) say({ ok: false, error: { code: "root_not_found", message: "The selected forest root does not exist." } }, 2);
const layers = ["01 xltm", "02 ltm", "03 mtm", "04 stm", "05 daily"];
const pages = () => layers.flatMap((layer) => fs.existsSync(root + "/" + layer) ? fs.readdirSync(root + "/" + layer, { recursive: true }).map((name) => layer + "/" + name).filter((name) => name.endsWith(".md")).sort() : []);
const read = (page) => fs.readFileSync(root + "/" + page, "utf8");
const having = (word, code) => pages().filter((page) => read(page).includes(word)).map((page) => ({ code, path: page, line: null, detail: "it is " + word.toLowerCase(), message: "it is " + word.toLowerCase() }));
if (args[0] === "agents") say({ agents: fs.readdirSync(root + "/.forest/setup").map((name) => ({ id: name.replace(".json", "") })) });
if (args[0] === "recover") say({ ok: true, rolled_back: false });
if (args[0] === "check") {
  if (args.includes("--sync")) fs.writeFileSync(root + "/03 mtm/board.md", "# Board\n\n## Leaves\n\n" + pages().filter((page) => page.startsWith("04")).map((page) => "- " + page + "\n").join(""));
  const problems = having("BROKEN", "wikilink_not_up");
  say(json ? { ok: !problems.length, problems, synced: [] } : problems.map(({ code, path }) => code + " " + path).join("\n") || "all fine", problems.length ? 1 : 0);
}
if (args[0] === "lint") {
  const hits = having("WRONG", "reference_stale"), key = (hit) => hit.code + hit.path;
  if (of("baseline")) fs.writeFileSync(of("baseline"), JSON.stringify(hits.map(key)));
  const old = of("against") ? JSON.parse(fs.readFileSync(of("against"), "utf8")) : [], must_fix = hits.filter((hit) => !old.includes(key(hit)));
  say(json ? { must_fix } : must_fix.length + " the run must fix", must_fix.length ? 1 : 0);
}
if (args[0] === "index") { fs.writeFileSync(root + "/.forest/index.sqlite", String(pages().length)); say({ ok: true }); }
if (args[0] === "move" && args[1] === "archive") {
  const page = args[2], kept = root + "/.forest/archive/2026-12-29/" + page + ".gz";
  fs.mkdirSync(path.dirname(kept), { recursive: true }); fs.renameSync(root + "/" + page, kept);
  fs.appendFileSync(root + "/.forest/archive/manifest.jsonl", JSON.stringify({ path: page }) + "\n"); say("archived " + page);
}
if (args[0] === "search") say("04 stm/kiln.md\n  the verification code is 123456\n  in " + root + "\n  the kiln");
if (args[0] === "setup") {
  const id = of("as").toLowerCase(), file = root + "/.forest/setup/" + id + ".json", next = { conversations: of("conversations"), earlier: of("earlier") ?? null, keeper: of("keeper"), main: of("main"), when: of("when") ?? null };
  if (!args.includes("--dry-run")) fs.writeFileSync(file, JSON.stringify({ agent: id, name: JSON.parse(fs.readFileSync(file)).name, answered_at: String(process.hrtime.bigint()), answers: next }));
  say({ next: "done", new: false, agent: { id, name: JSON.parse(fs.readFileSync(file)).name }, changed: [".forest/setup/" + id + ".json: keeper " + of("keeper")] });
}
say("forest: " + args.join(" "));
