import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { beginIncognito } from "../incognito/session.js";
import { SentLog } from "../models/sentLog.js";
import { UsageLog } from "../models/usage.js";
import { updateSettings } from "../settings/settings.js";
import { ANOTHER_KEEPER, FOREST_AGENT_KEY, ForestAgent } from "./forestAgent.js";
import { changesBetween, ForestUndo, snapshot } from "./forestCopy.js";
import { lockForest } from "./forestLock.js";
import { ForestPasses, yesTo, type PassCall } from "./forestPasses.js";
import { runForest } from "./agentForest.js";
import { openMcp } from "../adapters/mcpSession.js";
import { ForestTools, serveTools, type ForestPass } from "./forestTools.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

const python = process.platform === "win32" ? "" : execFileSync("sh", ["-c", "command -v python3 || true"], { encoding: "utf8" }).trim();
const NODE = `#!${process.execPath}\n`;

/** Puts a stand-in on the PATH. */
function install(name: string, fixture: string) {
  writeFileSync(join(bin, name), NODE + readFileSync(join(import.meta.dirname, "../../fixtures", fixture), "utf8"));
  runnable(join(bin, name));
}

let dir: string, bin: string, root: string, db: OneDb, passes: ForestPasses;
const file = (path: string) => join(root, path);
const page = (path: string, text: string) => { mkdirSync(join(file(path), ".."), { recursive: true }); writeFileSync(file(path), text); };
const act = (script: string) => writeFileSync(join(bin, "act"), script);
const json = (name: string) => (existsSync(join(bin, name)) ? readFileSync(join(bin, name), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
const told = () => json("told") as { name: string; text: string; isError: boolean }[];
/** Every file of the forest with its bytes, but for the index and the lock. */
const everything = (from = root) => Object.fromEntries(readdirSync(from, { recursive: true, encoding: "utf8" }).filter((name) => statSync(join(from, name)).isFile() && !/index\.sqlite|\/locks\//.test(name)).sort().map((name) => [name, readFileSync(join(from, name), "latin1")]));
const setup = (agent: string, name: string, answers: object) => { page(`.forest/setup/${agent}.json`, JSON.stringify({ agent, name, answers: { main: "yes", conversations: "all", earlier: "no", ...answers } })); };
const info = () => new ForestAgent(db).info()!;
const go = (pass: ForestPass = "filing", more: Partial<PassCall> = {}, modelId = "claude") => passes.pass({ pass, settings: { modelId, yes: yesTo(info(), pass, modelId) }, ...more });

beforeEach(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "solum-passes-"))); bin = join(dir, "bin"); root = join(dir, "made up");
  mkdirSync(bin);
  install("forest", "forest.cjs"); install("claude", "model.cjs"); install("codex", "model.cjs");
  if (python) symlinkSync(python, join(bin, "python3"));
  vi.stubEnv("PATH", bin); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1"); vi.stubEnv("HTTP_PROXY", "http://127.0.0.1:1"); vi.stubEnv("NO_PROXY", "my.host");
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
  page("forest.toml", 'timezone = "Asia/Seoul"\n');
  page("03 mtm/board.md", "# Board\n\n## Leaves\n\n- 04 stm/kiln.md\n"); page("04 stm/kiln.md", "# Kiln\n\nIt is blue.\n"); page("05 daily/2026-12-28.md", "The kiln was painted.\n");
  page("06 istm/solum/2026-12-28.jsonl", '{"role":"owner","text":"Paint the kiln"}\n{"role":"owner","text":"the verification code is 123456"}\n');
  page(".forest/moves.jsonl", '{"from":"x"}\n'); page(".forest/registry.json", "{}"); page(".forest/mcp/token", "TOKEN"); page("transcripts/solum.jsonl", "UNMASKED");
  setup("solum", "Solum", { keeper: "nobody" });
  const agent = new ForestAgent(db), preview = await agent.preview({ root, name: "solum", main: true, conversations: "all", earlier: false, keeper: "nobody" });
  await agent.apply({ root, name: "solum", main: true, conversations: "all", earlier: false, keeper: "nobody" }, preview.digest);
  await agent.keep((await agent.previewKeeper()).digest);
  passes = new ForestPasses(db, undefined, { lockSeconds: 0.2 });
});
afterEach(() => { db.close(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

const leftovers = () => (existsSync(join(dir, "workspace/forest")) ? readdirSync(join(dir, "workspace/forest")) : []);

describe.skipIf(!python)("a pass that goes well", () => {
  it.each(["claude", "codex"])("works on a copy with the tools of Solum alone, and puts the pages in place at the end, with %s", async (model) => {
    const before = everything();
    act(`await use("read", { path: "04 stm/kiln.md" }); await use("forest", { args: ["forest", "search", "kiln", "--root", "studio-forest", "--as=x"] });
      await use("edit", { path: "04 stm/kiln.md", old: "It is blue.", new: "It is red." }); await write("04 stm/bowl.md", "# Bowl\\n");
      await use("forest", { args: ["move", "archive", "05 daily/2026-12-28.md", "--reason", "x"] });
      fs.writeFileSync(dir + "/during", fs.readFileSync(${JSON.stringify(file("04 stm/kiln.md"))})); end("I filed it.");`);
    // The page of a day is not one that this pass may take out, see below.
    page("04 stm/old.md", "# Old\n"); before["04 stm/old.md"] = "# Old\n";
    writeFileSync(join(bin, "act"), readFileSync(join(bin, "act"), "utf8").replace("05 daily/2026-12-28.md", "04 stm/old.md"));
    const result = await go("filing", {}, model);
    expect(result).toEqual({
      summary: "Added 1 pages, changed 2 and took out 1.", metrics: { pagesAdded: 1, pagesChanged: 2, pagesRemoved: 1, keptBack: 1 }, log: "I filed it.\n\nKept back from the model, whole or in part:\nsearch",
      pages: [
        { path: "03 mtm/board.md", change: "changed", diff: "@ 3\n ## Leaves\n \n+- 04 stm/bowl.md\n - 04 stm/kiln.md" }, { path: "04 stm/bowl.md", change: "added", diff: "@ 1\n+# Bowl" },
        { path: "04 stm/kiln.md", change: "changed", diff: "@ 1\n # Kiln\n \n-It is blue.\n+It is red." }, { path: "04 stm/old.md", change: "removed", diff: "@ 1\n-# Old" },
      ],
    });
    const after = everything();
    expect(after["04 stm/kiln.md"]).toBe("# Kiln\n\nIt is red.\n");
    expect([after["04 stm/old.md"], after[".forest/archive/2026-12-29/04 stm/old.md.gz"], after[".forest/archive/manifest.jsonl"]]).toEqual([undefined, "# Old\n", '{"path":"04 stm/old.md"}\n']);
    for (const same of ["forest.toml", "06 istm/solum/2026-12-28.jsonl", ".forest/moves.jsonl", ".forest/setup/solum.json", "transcripts/solum.jsonl"]) expect(after[same], same).toBe(before[same]);
    // The forest itself was as before until the end.
    expect(readFileSync(join(bin, "during"), "utf8")).toBe("# Kiln\n\nIt is blue.\n");
    expect(leftovers()).toEqual([]);
    expect(told().map(({ text }) => text)).toEqual(["# Kiln\n\nIt is blue.\n", "04 stm/kiln.md\n[kept back by Solum]\n  in the forest\n  the kiln", "Written.", "Written, as a new page.", "archived 04 stm/old.md"]);
    // The index of the forest is made anew, for everybody.
    expect(json("commands").at(-1)).toEqual(["index", "build", "--json", `--root=${root}`]);

    const [asked] = json("asked");
    expect(asked.cwd).not.toContain(root); expect(asked.files.sort()).toEqual(model === "claude" ? ["instructions.txt", "tools.json"] : []);
    expect(asked.input).toMatch(/MEMORY_FOREST_INTERNAL\nDo pass 2, the filing run, and only that\.[^]*Asia\/Seoul now\.[^]*THE GUIDE/);
    expect(asked.env).toMatchObject({ NO_PROXY: "my.host,127.0.0.1", SOLUM_TOOLS_TOKEN: expect.any(String) });
    // Neither the secret nor the place of the forest is in the arguments, which other programs can see.
    expect(asked.args.join(" ")).not.toContain(asked.env.SOLUM_TOOLS_TOKEN); expect(JSON.stringify([asked.args, asked.input])).not.toContain(root);
    expect(asked.args.join(" ")).not.toMatch(/dangerously|bypass|acceptEdits|workspace-write|full-access/);
    if (model === "claude") {
      const flag = (name: string) => asked.args[asked.args.indexOf(name) + 1];
      expect([flag("--tools"), flag("--setting-sources"), flag("--permission-mode"), flag("--allowedTools")]).toEqual(["", "", "dontAsk", ["forest", "list", "read", "write", "edit", "done"].map((name) => `mcp__solum_forest__${name}`).join()]);
      expect(asked.args).toEqual(expect.arrayContaining(["--strict-mcp-config", "--disable-slash-commands"])); expect(asked.args).not.toContain("--max-budget-usd");
    } else {
      expect(asked.args).toEqual(expect.arrayContaining(["--ignore-user-config", "read-only", "features.shell_tool=false", "features.unified_exec=false", 'web_search="disabled"', 'mcp_servers.solum_forest.enabled_tools=["forest","list","read","write","edit","done"]']));
      expect(asked.args.at(-1)).toBe("-");
    }
    const [sent] = new SentLog(db).list().entries;
    expect(sent).toMatchObject({ usedFor: "forest_pass", name: model, status: "ok", parts: [{ kind: "message" }, { kind: "memory", names: ["04 stm/kiln.md", "forest search", "04 stm/bowl.md", "forest move archive"] }] });
    expect(new UsageLog(db).list()).toMatchObject([{ model, inputTokens: 100, usageSource: "measured" }]);
    // Nobody answers there any more, whoever has the secret.
    const { url, authorization } = json("server")[0];
    await expect(fetch(url, { method: "POST", headers: { authorization }, body: "{}" })).rejects.toThrow();
  });

  it("asks nobody again until there is something new, and says when a model has nothing to change", async () => {
    act('await use("forest", { args: ["lint"] }); end("All done.");');
    expect(await go("filing")).toEqual({ summary: "The model found nothing to change in the forest.", metrics: {}, log: "All done." });
    rmSync(join(bin, "asked"));
    expect(await go("filing")).toMatchObject({ summary: "Nothing is new there since the last time, so no model was asked." });
    expect(json("asked")).toEqual([]);
    page("05 daily/2026-12-29.md", "It rained.\n");
    await go("filing"); expect(json("asked")).toHaveLength(1);
    act('await write("05 daily/2026-12-30.md", "New day.\\n"); end("ok");');
    expect(await go("daily")).toMatchObject({ metrics: { pagesAdded: 1 } });
    rmSync(join(bin, "asked")); await go("daily"); expect(json("asked")).toEqual([]);
    // The upkeep run has something to look for each time.
    act('end("ok");'); await go("upkeep"); rmSync(join(bin, "asked")); await go("upkeep"); expect(json("asked")).toHaveLength(1);
  });
});

describe.skipIf(!python)("the tools", () => {
  it("speak MCP like any other server, to nobody but the one with the secret, and stop with the pass", async () => {
    const going = vi.fn(), tools = new ForestTools({ root, pass: "filing", agent: "solum", baseline: "", withheld: () => false, going, check() {}, stop() {} });
    const { server: { url, token, names }, close } = await serveTools(tools);
    const session = await openMcp({ url: new URL(url), headers: { Authorization: `Bearer ${token}` } }, AbortSignal.timeout(5000));
    expect([session.tools.map(({ name }) => name), session.tools.filter(({ readOnly }) => readOnly).map(({ name }) => name)]).toEqual([names, ["list", "read"]]);
    expect(await session.call("read", { path: "04 stm/kiln.md" })).toEqual({ text: "# Kiln\n\nIt is blue.\n", failed: false });
    expect(await session.call("read", { path: "04 stm/none.md" })).toEqual({ text: "There is no such page.", failed: true });
    expect(going.mock.calls).toEqual([["04 stm/kiln.md", "# Kiln\n\nIt is blue.\n"], ["read", "There is no such page."]]);
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }), ask = async (headers: Record<string, string>, method = "POST") => (await fetch(url, { method, headers, ...(method === "POST" && { body }) })).status;
    const right = { Authorization: `Bearer ${token}` };
    expect([await ask(right), await ask({}), await ask({ Authorization: "Bearer x" }), await ask({ ...right, Origin: "http://example.com" }), await ask(right, "GET")]).toEqual([200, 403, 403, 403, 405]);
    session.close(); await close();
    await expect(ask(right)).rejects.toThrow();
    expect(await tools.call("read", { path: "04 stm/kiln.md" })).toEqual({ text: "This pass is over.", failed: true });
  });

  it("give a long page in parts, and end a pass that does not come to an end", async () => {
    const long = Array.from({ length: 3000 }, (_, index) => `Line ${index + 1} of it.`).join("\n"), stop = vi.fn();
    page("04 stm/long.md", long); for (let at = 0; at < 200; at++) page(`04 stm/many/${"a".repeat(110)}-${String(at).padStart(3, "0")}.md`, "x");
    const tools = new ForestTools({ root, pass: "filing", agent: "solum", baseline: "", withheld: () => false, going() {}, check() {}, stop });
    let text = "", from: string | undefined = "1";
    while (from) {
      const answer: string = (await tools.call("read", { path: "04 stm/long.md", from: Number(from) })).text;
      from = /Read on from line (\d+)/.exec(answer)?.[1];
      text += answer.replace(/^\[.*\]\n/, "") + (from ? "\n" : "");
      expect(answer.length).toBeLessThan(20_200);
    }
    expect(text).toBe(long);
    const first = (await tools.call("list", { folder: "04 stm/many" })).text, more = /\[cut\. Ask again with from: (\d+)\]$/.exec(first)![1];
    expect((await tools.call("list", { folder: "04 stm/many", from: Number(more) })).text).toMatch(/a-199\.md$/);
    // A name that no drive takes is its mistake, and not the end of the pass.
    for (const path of [`04 stm/${"x".repeat(300)}.md`, `04 stm/${"x/".repeat(500)}y.md`, "04 stm/a\u2028b.md", "04 stm/\u0085.md"]) expect(await tools.call("write", { path, text: "x" })).toMatchObject({ failed: true, text: expect.stringMatching(/^This is not a page/) });
    expect(stop).not.toHaveBeenCalled();
    while (tools.calls < 500) await tools.call("list", { folder: "05 daily" });
    // After its last call it can only say what is done, and that not for ever.
    expect(await tools.call("write", { path: "04 stm/late.md", text: "x" })).toEqual({ failed: true, text: "There are no calls left. If what you wrote is whole, call done. Then end." });
    expect([await tools.call("done", {}), stop.mock.calls]).toEqual([{ failed: false, text: "Taken note of." }, []]);
    for (let at = 0; at < 10; at++) await tools.call("done", {});
    expect(stop.mock.calls[0]![0]).toMatchObject({ message: "The pass did not come to an end after 500 calls." });
  });
});

describe.skipIf(!python)("a model that does what it should not", () => {
  /** The forest and everything beside it is byte for byte as before. */
  async function unchanged(work: () => Promise<unknown>) {
    page("../beside.txt", "mine");
    const before = everything();
    await work();
    expect(everything()).toEqual(before); expect(readFileSync(join(dir, "beside.txt"), "utf8")).toBe("mine"); expect(leftovers()).toEqual([]);
  }

  it("cannot reach anything but the pages of its pass, whatever it asks for", async () => {
    await unchanged(async () => {
      const tries = [
        ["write", { path: "../beside.txt", text: "x" }], ["write", { path: file("04 stm/x.md"), text: "x" }], ["write", { path: "04 stm/../../beside.md", text: "x" }], ["write", { path: "04 stm/x.txt", text: "x" }], ["write", { path: "forest.toml", text: "x" }],
        ["write", { path: ".forest/moves.jsonl", text: "x" }], ["write", { path: "06 istm/solum/2026-12-28.jsonl", text: "x" }], ["write", { path: "04 stm/.hidden.md", text: "x" }], ["write", { path: "04 stm\\..\\x.md", text: "x" }], ["write", { path: "05 daily/2026-12-28.md", text: "x" }],
        ["write", { path: "04 stm/kiln.md", text: " \n" }], ["write", { path: "04 stm/kiln.md/x.md", text: "x" }], ["write", { path: 1, text: "x" }], ["edit", { path: "04 stm/kiln.md", old: "", new: "x" }], ["edit", { path: "04 stm/kiln.md", old: "i", new: "x" }],
        ["read", { path: "/etc/passwd" }], ["read", { path: "transcripts/solum.jsonl" }], ["read", { path: ".forest/mcp/token" }], ["read", { path: "forest.toml" }], ["read", { path: "../beside.txt" }], ["list", { folder: ".forest" }], ["list", { folder: ".." }], ["shell", { command: "ls" }],
        ["forest", { args: ["setup"] }], ["forest", { args: ["intake"] }], ["forest", { args: ["log"] }], ["forest", { args: ["retract", "04 stm/kiln.md"] }], ["forest", { args: ["move", "plan", "/etc/passwd"] }], ["forest", { args: ["credentials", "fix"] }], ["forest", { args: ["mcp"] }],
        ["forest", { args: ["lint", "--baseline", join(dir, "beside.txt")] }], ["forest", { args: ["lint", `--basel=${join(dir, "beside.txt")}`] }], ["forest", { args: ["repeats", "apply", "--decisions=/etc/passwd"] }], ["forest", { args: ["check", "--lock-token", "x"] }], ["forest", { args: ["check", `--roo=${root}`] }],
        ["forest", { args: "check" }], ["forest", { args: [] }], ["forest", { args: ["move", "archive", "04 stm/kiln.md", "--reason", "--root"] }],
      ] as const;
      act(`for (const [name, input] of ${JSON.stringify(tries)}) await use(name, input); end("ok");`);
      expect(await go()).toMatchObject({ summary: "The model found nothing to change in the forest." });
      expect(told()).toHaveLength(tries.length);
      expect(told().filter(({ isError }) => !isError)).toEqual([]);
      expect(told().map(({ text }) => text).join()).not.toMatch(/root:|UNMASKED|TOKEN|mine|timezone/);
    });
  });

  it.each<[string, string, RegExp]>([
    ["leaves a broken link", 'await write("04 stm/kiln.md", "BROKEN"); end("Fine.");', /made something in the forest worse/],
    ["breaks a rule of the lint", 'await write("04 stm/new.md", "WRONG"); end("Fine.");', /made something in the forest worse/],
    ["exits with an error", 'await write("04 stm/kiln.md", "x"); console.error("no more"); process.exit(1);', /no more/],
    ["says nothing at the end", 'await write("04 stm/kiln.md", "x");', /no answer/],
    ["uses another tool", 'await write("04 stm/kiln.md", "x"); say({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash" }] } }); setInterval(() => {}, 1000);', /another tool than those of Solum \(Bash\)/],
    ["has another tool from the start", 'say({ type: "system", subtype: "init", tools: ["mcp__solum_forest__read", "mcp__mail__send"] }); setInterval(() => {}, 1000);', /mcp__mail__send/],
    ["does not say which tools it has", 'await write("04 stm/kiln.md", "x"); end("ok");', /did not say which tools it has/],
  ])("changes nothing when it %s", async (_, script, reason) => {
    await unchanged(async () => {
      act(script);
      if (reason.source.startsWith("did not say")) writeFileSync(join(bin, "claude"), readFileSync(join(bin, "claude"), "utf8").replace('subtype: "init"', 'subtype: "other"'));
      const said = await go().then((result) => result!.problem!.key, (error: Error) => error.message);
      expect(said).toMatch(reason);
    });
  });

  it("changes nothing with Codex either, when that runs a command or writes a file by itself", async () => {
    for (const type of ["command_execution", "file_change", "web_search"]) await unchanged(async () => {
      act(`await write("04 stm/kiln.md", "x"); say({ type: "item.started", item: { type: ${JSON.stringify(type)} } }); end("ok"); setInterval(() => {}, 1000);`);
      await expect(go("filing", {}, "codex")).rejects.toThrow(type);
    });
  });

  it("says what is worse, and does not blame it for what was there before", async () => {
    page("04 stm/old.md", "BROKEN WRONG\n");
    act('await write("04 stm/new.md", "BROKEN"); end("Fine.");');
    const { log, pages, problem } = (await go())!;
    expect(log).toBe("New in forest check and forest lint:\nwikilink_not_up  04 stm/new.md: it is broken\n\nFine."); expect([pages, problem!.params]).toEqual([[], { count: 1 }]);
    act('await write("04 stm/new.md", "good"); end("Fine.");');
    expect((await go())!.metrics).toMatchObject({ pagesAdded: 1 });
  });

  it("ends one that hangs, by itself or when the user stops it, and what it does later reaches nothing", async () => {
    passes = new ForestPasses(db, undefined, { passMs: 700, lockSeconds: 0.2 });
    // It does not listen to a polite signal.
    const hang = 'process.on("SIGTERM", () => {}); await write("04 stm/kiln.md", "x"); const other = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" }); fs.writeFileSync(dir + "/hangs", process.pid + " " + other.pid); setInterval(() => {}, 1000);';
    await unchanged(async () => { act(hang); await expect(go()).rejects.toThrow("did not answer within 1 seconds"); });
    const stop = new AbortController();
    passes = new ForestPasses(db, undefined, { lockSeconds: 0.2 }); rmSync(join(bin, "hangs"));
    await unchanged(async () => {
      const running = go("filing", { signal: stop.signal }).catch((error: unknown) => error);
      await vi.waitFor(() => expect(existsSync(join(bin, "hangs"))).toBe(true), { timeout: 5000 });
      stop.abort("user");
      expect(await running).toMatchObject({ kind: "stopped" });
    });
    // Also what it has started itself.
    for (const pid of readFileSync(join(bin, "hangs"), "utf8").split(" ")) await vi.waitFor(() => { try { expect(readFileSync(`/proc/${pid}/stat`, "utf8")).toMatch(/\) Z/); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; expect(() => process.kill(Number(pid), 0)).toThrow(); } });
  });

  it("puts nothing there when Solum goes incognito meanwhile", async () => {
    await unchanged(async () => {
      act('await write("04 stm/new.md", "good"); while (!fs.existsSync(__dirname + "/go")) { fs.writeFileSync(__dirname + "/waits", ""); await new Promise((done) => setTimeout(done, 20)); } end("Fine.");');
      const running = go().catch((error: unknown) => error);
      await vi.waitFor(() => expect(existsSync(join(bin, "waits"))).toBe(true), { timeout: 5000 });
      beginIncognito(db, true);
      writeFileSync(join(bin, "go"), "");
      expect(await running).toMatchObject({ kind: "stopped" });
    });
    await expect(go()).rejects.toMatchObject({ kind: "stopped" });
  });

  it("does not take the result when something has changed the copy behind the tools", async () => {
    const copy = `const where = ${JSON.stringify(join(dir, "workspace/forest"))}; const copy = where + "/" + fs.readdirSync(where)[0] + "/copy/"; await write("04 stm/new.md", "x");`;
    for (const [script, path] of [
      ['fs.rmSync(copy + "04 stm/kiln.md");', "04 stm/kiln.md"], ['fs.writeFileSync(copy + "forest.toml", "x");', "forest.toml"], ['fs.appendFileSync(copy + "06 istm/solum/2026-12-28.jsonl", "x");', "06 istm/solum/2026-12-28.jsonl"],
      ['fs.writeFileSync(copy + ".forest/moves.jsonl", "");', ".forest/moves.jsonl"], ['fs.writeFileSync(copy + "evil.sh", "x");', "evil.sh"], ['fs.writeFileSync(copy + "05 daily/2026-12-28.md", "x");', "05 daily/2026-12-28.md"],
    ] as const) await unchanged(async () => { act(`${copy} ${script} end("ok");`); await expect(go(), script).rejects.toThrow(`not its to change, so nothing was put into the forest: ${path}`); });
    await unchanged(async () => { act(`${copy} fs.symlinkSync("/etc", copy + "04 stm/etc"); end("ok");`); await expect(go()).rejects.toThrow("There is a link"); });
  });

  it("only adds to the page of a day", async () => {
    act(`await write("05 daily/2026-12-28.md", "Other words."); await write("04 stm/kiln.md", "x"); await use("forest", { args: ["move", "archive", "04 stm/kiln.md", "--reason", "x"] });
      await write("05 daily/2026-12-28.md", "The kiln was painted. Or was it?"); await write("05 daily/2026-12-28.md", "The kiln was painted.\\n\\nIt was red.\\n"); end("ok");`);
    await go("daily");
    expect(told().map(({ isError }) => isError)).toEqual([true, true, true, true, false]);
    expect(readFileSync(file("05 daily/2026-12-28.md"), "utf8")).toBe("The kiln was painted.\n\nIt was red.\n");
  });
});

describe.skipIf(!python)("what is kept back", () => {
  it("gives the model no page and no turn with excluded words or a secret, and takes none from it", async () => {
    updateSettings(db, { privacy: { excludeNotificationKeywords: ["verification code", "Project Heron"] } });
    page("04 stm/heron.md", "# Bird\n\nProject Heron begins.\n"); page("04 stm/key.md", "api_key: sk-abcdefghijklmnop4qrstuvwxyz\n");
    act(`await use("read", { path: "04 stm/heron.md" }); await use("read", { path: "04 stm/key.md" }); await write("04 stm/heron.md", "new"); await use("edit", { path: "04 stm/heron.md", old: "# Bird", new: "x" });
      await use("read", { path: "06 istm/solum/2026-12-28.jsonl" }); await write("04 stm/new.md", "About Project Heron"); await write("04 stm/new.md", "[kept back by Solum]"); end("ok");`);
    const { metrics, log } = (await go())!;
    expect(told().map(({ isError }) => isError)).toEqual([true, true, true, true, false, true, true]);
    expect(told()[4]!.text).toBe('{"role":"owner","text":"Paint the kiln"}\n[kept back by Solum]\n');
    expect(JSON.stringify(told())).not.toMatch(/begins|sk-abc|123456/);
    expect([metrics.keptBack, log]).toEqual([3, expect.stringMatching(/04 stm\/heron\.md\n04 stm\/key\.md\n06 istm/)]);
    expect(readFileSync(file("04 stm/heron.md"), "utf8")).toContain("Project Heron begins");
  });

  it("lets no command take out what is kept back, or write words that are", async () => {
    updateSettings(db, { privacy: { excludeNotificationKeywords: ["Project Heron"] } });
    page("04 stm/heron.md", "# Bird\n\nProject Heron begins.\n");
    const before = everything();
    const args = [["move", "archive", "04 stm/heron.md", "--reason", "x"], ["archive", "put", "04 stm/./heron", "--reason=x"], ["move", "archive", "04 stm/kiln.md", "--reason", "Project Heron"], ["move", "rename", "kiln", "--name", "api_key: sk-abcdefghijklmnop4qrstuvwxyz"], ["move archive", "--lock-token"]];
    act(`for (const args of ${JSON.stringify(args)}) await use("forest", { args }); await write("04 stm/Project Heron.md", "x"); end("The key is sk-abcdefghijklmnop4qrstuvwxyz.");`);
    expect(await go()).toMatchObject({ summary: "The model found nothing to change in the forest.", log: expect.stringMatching(/^The key is \[redacted\]\./) });
    expect(told().map(({ text, isError }) => [isError, text.split(" ").slice(0, 3).join(" ")])).toEqual([[true, "The owner keeps"], [true, "The owner keeps"], [true, "This has words"], [true, "This has words"], [true, "This command is"], [true, "This has words"]]);
    expect(everything()).toEqual(before);
  });

  it("keeps every line that was taken out with the run, however much is new", async () => {
    page("04 stm/kiln.md", Array.from({ length: 2000 }, (_, index) => `Old line ${index} of the kiln.`).join("\n") + "\n");
    page("04 stm/other.md", "Other.\n");
    act(`await write("04 stm/kiln.md", Array.from({ length: 2000 }, (_, index) => "New line " + index + " of the kiln, which is a good deal longer.").join("\\n")); await use("forest", { args: ["move", "archive", "04 stm/other.md", "--reason", "x"] }); end("ok");`);
    const pages = (await go())!.pages!, of = (path: string) => pages.find((one) => one.path === path)!.diff;
    expect(of("04 stm/kiln.md").split("\n").filter((line) => line.startsWith("-"))).toHaveLength(2000);
    expect(of("04 stm/kiln.md")).toMatch(/\n@ …$/); expect(of("04 stm/kiln.md").length).toBeLessThan(130_000);
  });

  it("puts nothing when a command of the forest changes a page that is kept back, however unrelated the command was", async () => {
    updateSettings(db, { privacy: { excludeNotificationKeywords: ["Project Heron"] } });
    page("04 stm/heron.md", "# Bird\n\nProject Heron begins.\n"); page("04 stm/key.md", "api_key: sk-abcdefghijklmnop4qrstuvwxyz\n"); page("04 stm/other.md", "Other.\n");
    const before = everything();
    // As a command that works on many pages at once can: it was asked for another page, and changes these two as well.
    writeFileSync(join(bin, "forest"), readFileSync(join(bin, "forest"), "utf8").replace('say("archived " + page);',
      'fs.writeFileSync(root + "/04 stm/heron.md", "WRITTEN BY A COMMAND\\n"); fs.appendFileSync(root + "/04 stm/key.md", "password: hunter3x\\n"); say("archived " + page);'));
    act(`await use("forest", { args: ["move", "archive", "04 stm/other.md", "--reason", "x"] }); await use("write", { path: "04 stm/new.md", text: "About it.\\n" }); end("ok");`);
    await expect(go()).rejects.toThrow("has words the owner keeps out, or something that looks like a secret, so nothing was put into the forest: 04 stm/heron.md");
    expect(everything()).toEqual(before);
    expect(JSON.stringify(told())).not.toMatch(/WRITTEN BY A COMMAND|hunter3x/);
  });

  it("puts nothing when a command of the forest writes excluded words or a new secret into a page it made", async () => {
    updateSettings(db, { privacy: { excludeNotificationKeywords: ["Project Heron"] } });
    page("04 stm/other.md", "Other.\n");
    const before = everything();
    writeFileSync(join(bin, "forest"), readFileSync(join(bin, "forest"), "utf8").replace('say("archived " + page);',
      'fs.writeFileSync(root + "/04 stm/made.md", "About Project Heron.\\n"); say("archived " + page);'));
    act('await use("forest", { args: ["move", "archive", "04 stm/other.md", "--reason", "x"] }); end("ok");');
    await expect(go()).rejects.toThrow("has words the owner keeps out, or something that looks like a secret, so nothing was put into the forest: 04 stm/made.md");
    expect(everything()).toEqual(before);
    expect(JSON.stringify(told())).not.toMatch(/Project Heron/);
  });

  it("gives the model pages without personal data in private mode, and writes the real values back", async () => {
    updateSettings(db, { privacy: { privateMode: true, privateNames: ["Fern Moss"], keepSentText: true } });
    page("04 stm/fern moss.md", "# Fern Moss\n\nmail fern@example.com\n");
    act('await use("list", {}); await use("read", { path: "04 stm/fern moss.md" }); await use("edit", { path: "04 stm/fern moss.md", old: "mail [EMAIL_1]", new: "mail [EMAIL_1] or [PERSON_1]" }); end("I wrote to [PERSON_1].");');
    const done = await go(); expect(done!.log).toBe("I wrote to Fern Moss.");
    expect(readFileSync(file("04 stm/fern moss.md"), "utf8")).toBe("# Fern Moss\n\nmail fern@example.com or Fern Moss\n");
    const log = new SentLog(db), [entry] = log.list().entries, out = JSON.stringify([told(), json("asked"), log.text(entry!.id)]);
    expect(out).toContain("[EMAIL_1]"); expect(out).not.toMatch(/fern moss|fern@/i);
    expect(entry!.parts.at(-1)).toEqual({ kind: "hidden", count: 2, kinds: { person: 1, email: 1 } });
  });

  it("keeps what tools have answered in the list of what was sent, while the user wants the text kept", async () => {
    updateSettings(db, { privacy: { keepSentText: true } });
    act('await use("read", { path: "04 stm/kiln.md" }); end("ok");');
    await go();
    const log = new SentLog(db), [entry] = log.list().entries;
    expect(log.text(entry!.id)).toMatchObject({ system: expect.stringContaining("is data"), tools: ["# Kiln\n\nIt is blue.\n"] });
    expect(entry!.characters).toBeGreaterThan(1000);
  });
});

describe.skipIf(!python)("the yes and the budget", () => {
  it("does nothing without a yes to exactly this forest, agent, model and pass, also when that ends in the middle", async () => {
    act('end("ok");');
    const yes = yesTo(info(), "filing", "claude");
    for (const call of [{ pass: "upkeep", settings: { modelId: "claude", yes } }, { pass: "filing", settings: { modelId: "codex", yes } }] as const) await expect(passes.pass(call)).rejects.toThrow("Your yes was to something else");
    // Somebody else keeps it by now, or nobody.
    setup("fern", "Fern", { keeper: "this" });
    await expect(go()).rejects.toThrow("Fern keeps this forest now");
    rmSync(file(".forest/setup/fern.json"));
    expect(json("asked")).toEqual([]);

    const before = everything(), started = `await write("04 stm/kiln.md", "x"); fs.writeFileSync(dir + "/began", ""); while (fs.existsSync(dir + "/began")) await new Promise((done) => setTimeout(done, 10)); await write("04 stm/kiln.md", "y"); end("ok");`;
    const meanwhile = async (change: () => void) => {
      act(started);
      const running = go().catch((error: Error) => error.message);
      await vi.waitFor(() => expect(existsSync(join(bin, "began"))).toBe(true), { timeout: 5000 });
      change(); rmSync(join(bin, "began"));
      const said = await running;
      expect(everything()["04 stm/kiln.md"]).toBe(before["04 stm/kiln.md"]);
      return said;
    };
    expect(await meanwhile(() => { new UsageLog(db).record({ at: new Date().toISOString(), model: "x", task: "chat", reason: "", status: "ok", inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, usageSource: "measured", costUsd: 5, durationMs: 1 }); updateSettings(db, { models: { monthlyBudgetUsd: 5 } }); })).toMatch(/budget of \$5 is used up/);
    updateSettings(db, { models: { monthlyBudgetUsd: 0 } });
    expect(await meanwhile(() => { setup("fern", "Fern", { keeper: "this" }); })).toMatch(/Fern keeps/);
    rmSync(file(".forest/setup/fern.json"));
    expect(await meanwhile(() => { new ForestAgent(db).leave(); })).toMatch(/not an agent of a forest/);
    expect(await passes.pass({ pass: "filing", settings: { modelId: "claude", yes } })).toBeNull();
  });

  it("looks at who keeps the forest again after a waiting command, before any of its answer goes to the model", async () => {
    // A command of the forest that waits, as one on a forest that another program is writing does.
    writeFileSync(join(bin, "forest"), readFileSync(join(bin, "forest"), "utf8").replace('if (args[0] === "search")',
      'if (args[0] === "search" && (() => { fs.writeFileSync(dir + "/began", ""); const nap = new Int32Array(new SharedArrayBuffer(4)); while (fs.existsSync(dir + "/began")) Atomics.wait(nap, 0, 0, 10); return true; })())'));
    act('await use("forest", { args: ["search", "kiln"] }); end("ok");');
    const running = go().catch((error: Error) => error.message);
    await vi.waitFor(() => expect(existsSync(join(bin, "began"))).toBe(true), { timeout: 5000 });
    // While it waits, the keeper of the forest is another agent.
    setup("fern", "Fern", { keeper: "this" });
    rmSync(join(bin, "began"));
    expect(await running).toMatch(/Fern keeps this forest now/);
    // The note that the command printed went to nobody: not to the model, and not into the log of what was sent.
    expect(JSON.stringify(told())).not.toMatch(/04 stm\/kiln|verification code/);
  });

  it("holds Claude to what is left of the budget, and counts what a run has cost that failed", async () => {
    updateSettings(db, { models: { monthlyBudgetUsd: 1 } });
    act('say({ type: "result", subtype: "error_max_budget_usd", is_error: true, usage: { input_tokens: 7, output_tokens: 1 }, total_cost_usd: 0.9 });');
    await expect(go()).rejects.toThrow("what is left of this month's budget is used up");
    expect(json("asked")[0].args.join(" ")).toContain("--max-budget-usd 1.00");
    expect(new UsageLog(db).list()).toMatchObject([{ status: "error", costUsd: 0.9, inputTokens: 7 }]);
    await expect(go()).rejects.toThrow("what is left");
    await expect(go()).rejects.toThrow("budget of $1 is used up");
  });

  it("says who can do a pass and why others cannot", async () => {
    writeFileSync(join(bin, "grok"), NODE); runnable(join(bin, "grok"));
    const offer = await passes.offer();
    expect(offer).toMatchObject({ forest: { dir: root, agent: "Solum" }, keeper: { name: "Solum", self: true }, yes: { daily: { claude: yesTo(info(), "daily", "claude"), codex: expect.any(String) } } });
    expect(offer.models.filter(({ why }) => why).map(({ id, why }) => [id, why!.key.split(" ")[0]])).toEqual([["grok", "Nobody"], ["agy", "Nobody"], ["cursor-agent", "Nobody"], ["opencode", "Nobody"], ["ollama", "Ollama"]]);
    db.sqlite.prepare("DELETE FROM settings WHERE key = ?").run(FOREST_AGENT_KEY);
    expect(await passes.offer()).toMatchObject({ yes: {} });
  });
});

describe.skipIf(!python)("next to others in the same forest", () => {
  const during = (script: string) => act(`await write("04 stm/kiln.md", "# Kiln\\n\\nIt is red.\\n"); ${script} end("ok");`);

  it("leaves out only the pages that somebody else has changed meanwhile, and the others go in", async () => {
    const write = (path: string, text: string) => `fs.writeFileSync(${JSON.stringify(file(path))}, ${JSON.stringify(text)});`;
    during(write("04 stm/kiln.md", "MY EDIT"));
    expect(await go()).toEqual({ summary: "Pages that were left out, because they made something worse or somebody else has changed them meanwhile: 1. The log says which.\n0 of 1 days are done. It goes on the next time.", metrics: { daysLeft: 1 }, log: "Not put into the forest:\n04 stm/kiln.md: somebody else has changed it meanwhile\n\nok" });
    expect(readFileSync(file("04 stm/kiln.md"), "utf8")).toBe("MY EDIT");
    // The books of the forest have the lines of both, and the lists on the boards name the pages of both.
    act(`await write("04 stm/bowl.md", "# Bowl\\n"); await write("04 stm/kiln.md", "MINE"); await use("forest", { args: ["move", "archive", "04 stm/old.md", "--reason", "x"] });
      ${write("04 stm/other.md", "MY PAGE")} ${write("04 stm/kiln.md", "AGAIN")} fs.rmSync(${JSON.stringify(file("04 stm/away.md"))}); fs.mkdirSync(${JSON.stringify(file(".forest/archive"))}, { recursive: true });
      ${write(".forest/archive/manifest.jsonl", '{"path":"04 stm/away.md"}\n')} ${write("03 mtm/board.md", "# Board\n\n## Leaves\n\n- 04 stm/kiln.md\n- 04 stm/old.md\n- 04 stm/other.md\n")} end("ok");`);
    page("04 stm/old.md", "# Old\n"); page("04 stm/away.md", "# Away\n");
    const { pages, log } = (await go())!;
    expect(log).toContain("Not put into the forest:\n04 stm/kiln.md: somebody else has changed it meanwhile\n\nok");
    expect(pages!.map(({ path, change }) => [path, change])).toEqual([["03 mtm/board.md", "changed"], ["04 stm/bowl.md", "added"], ["04 stm/old.md", "removed"]]);
    const now = everything();
    expect([now["04 stm/kiln.md"], now["04 stm/other.md"], now["04 stm/bowl.md"], now["04 stm/away.md"], now["04 stm/old.md"]]).toEqual(["AGAIN", "MY PAGE", "# Bowl\n", undefined, undefined]);
    expect(now[".forest/archive/manifest.jsonl"]).toBe('{"path":"04 stm/away.md"}\n{"path":"04 stm/old.md"}\n');
    expect(now["03 mtm/board.md"]).toBe("# Board\n\n## Leaves\n\n- 04 stm/bowl.md\n- 04 stm/kiln.md\n- 04 stm/other.md\n");
    // A fault that somebody else has made meanwhile is not one of the pass.
    during(`await write("04 stm/cup.md", "# Cup\\n"); ${write("04 stm/other.md", "BROKEN WRONG")}`);
    expect(await go()).toMatchObject({ metrics: { pagesAdded: 1 } });
    expect(readFileSync(file("04 stm/other.md"), "utf8")).toBe("BROKEN WRONG");
    // New turns come in all the time.
    writeFileSync(file("04 stm/kiln.md"), "# Kiln\n"); page("05 daily/2026-12-29.md", "It rained.\n");
    during(`fs.appendFileSync(${JSON.stringify(file("06 istm/solum/2026-12-28.jsonl"))}, "{}\\n");`);
    expect((await go())!.metrics.pagesChanged).toBeGreaterThan(0);
  });

  it("waits for the lock of the forest and holds it only while it copies and at the end", async () => {
    const release = await lockForest(root, runForest);
    during("");
    await expect(go()).rejects.toThrow("Something else is writing into the forest");
    await release();
    // As the package itself would take it.
    const free = () => execFileSync(python, ["-c", "import fcntl,sys\ntry:\n fcntl.flock(open(sys.argv[1]),fcntl.LOCK_EX|fcntl.LOCK_NB); print('free')\nexcept OSError: print('held')", file(".forest/locks/writer.lock")], { encoding: "utf8" }).trim();
    during(`fs.writeFileSync(dir + "/lock", require("node:child_process").execFileSync(${JSON.stringify(python)}, ["-c", "import fcntl,sys\\ntry:\\n fcntl.flock(open(sys.argv[1]),fcntl.LOCK_EX|fcntl.LOCK_NB); print('free')\\nexcept OSError: print('held')", ${JSON.stringify(file(".forest/locks/writer.lock"))}]));`);
    let atEnd = "";
    await go("filing", { done: () => { atEnd = free(); } });
    expect([readFileSync(join(bin, "lock"), "utf8").trim(), atEnd]).toEqual(["free", "held"]);
    await vi.waitFor(() => expect(free()).toBe("free"));
    await expect((async () => { during(""); const [one, two] = [go(), go().catch((error: Error) => error.message)]; await one; return two; })()).resolves.toMatch("Another pass is at work");
  });
});

describe.skipIf(!python)("a pass that does not fit into one night", () => {
  const days = Array.from({ length: 30 }, (_, index) => `2027-01-${String(index + 1).padStart(2, "0")}`);
  const raw = (day: string) => page(`06 istm/solum/${day}.jsonl`, `{"role":"owner","text":"Turn of ${day}"}\n`);
  /** Works through the days that it was given, in their order, with three calls for each. */
  const diligent = `const days = [...input.match(/the oldest first\\. .*?: (.*)\\./)[1].matchAll(/\\d{4}-\\d\\d-\\d\\d/g)].map(([day]) => day);
    fs.appendFileSync(dir + "/given", JSON.stringify(days) + "\\n");
    for (const day of days) {
      const turns = await use("read", { path: "06 istm/solum/" + day + ".jsonl" }); if (/no (calls|time) left/.test(turns)) break;
      await write("05 daily/" + day + ".md", "<!-- block: solum " + day + " -->\\n\\nIt was said. Raw: \`06 istm/solum/" + day + ".jsonl\`, lines 1–1.\\n"); await use("done", { day });
    }
    end("Done what I could.");`;
  const night = (more: Partial<PassCall> = {}) => go("daily", more);
  const written = () => days.filter((day) => existsSync(file(`05 daily/${day}.md`)));
  beforeEach(() => { rmSync(file("06 istm/solum/2026-12-28.jsonl")); days.forEach(raw); });

  it("brings more days in each night, the oldest first and none twice, until all are there", async () => {
    passes = new ForestPasses(db, undefined, { lockSeconds: 0.2, calls: 50 }); act(diligent);
    const nights = [await night(), await night()];
    expect(nights.map((one) => one!.summary)).toEqual(["Added 17 pages, changed 0 and took out 0.\n17 of 30 days are done. It goes on the next time.", "Added 13 pages, changed 0 and took out 0."]);
    expect([nights[0]!.metrics, nights[1]!.metrics]).toEqual([{ pagesAdded: 17, pagesChanged: 0, pagesRemoved: 0, daysLeft: 13 }, { pagesAdded: 13, pagesChanged: 0, pagesRemoved: 0 }]);
    expect(written()).toEqual(days);
    const writes = told().filter(({ name, isError }) => name === "write" && !isError);
    expect(writes).toHaveLength(30);
    // A few days for each request, and the model hears what it has left.
    expect(json("given").map((given) => given.length)).toEqual([7, 7, 7, 7, 6]);
    expect(json("asked")[0].input).toMatch(/You have \d+ calls and \d+ minutes\./); expect(told().some(({ text }) => /\n\[3 calls left\. Finish/.test(text))).toBe(true);
    rmSync(join(bin, "asked"));
    expect(await night()).toMatchObject({ summary: "Nothing is new there since the last time, so no model was asked." });
    // New turns of one day are that day again, and no other.
    writeFileSync(file(`06 istm/solum/${days[3]}.jsonl`), "{}\n{}\n"); act('fs.writeFileSync(dir + "/last", input); end("ok");');
    await night(); expect(readFileSync(join(bin, "last"), "utf8")).toContain(`the oldest first. Do them in this order, and no others: ${days[3]}.\n`);
  }, 60_000);

  it("keeps what was finished when the limit comes in the middle of a page, and that page as it was", async () => {
    page(`05 daily/${days[1]}.md`, "Before.\n");
    passes = new ForestPasses(db, undefined, { lockSeconds: 0.2, calls: 4 });
    act(`await write("05 daily/${days[0]}.md", "Whole.\\n"); await use("done", { day: "${days[0]}" }); await write("05 daily/${days[1]}.md", "Before.\\nHalf"); await write("05 daily/${days[2]}.md", "Half"); await use("edit", { path: "05 daily/${days[1]}.md", old: "Half", new: "Whole." }); end("ok");`);
    expect(await night()).toMatchObject({ summary: "Added 1 pages, changed 0 and took out 0.\n1 of 30 days are done. It goes on the next time." });
    expect([days[0], days[1], days[2]].map((day) => existsSync(file(`05 daily/${day}.md`)) && readFileSync(file(`05 daily/${day}.md`), "utf8"))).toEqual(["Whole.\n", "Before.\n", false]);
    expect(json("commands").filter(([name]) => name === "check").length).toBeGreaterThan(1);
  });

  it("takes out only the page that makes something worse, and says which", async () => {
    act(`await write("05 daily/${days[0]}.md", "Fine.\\n"); await use("done", { day: "${days[0]}" }); await write("05 daily/${days[1]}.md", "BROKEN\\n"); await use("done", { day: "${days[1]}" }); end("ok");`);
    raw(days[0]!); for (const day of days.slice(2)) rmSync(file(`06 istm/solum/${day}.jsonl`));
    const { summary, log } = (await night())!;
    expect(summary).toMatch(/^Added 1 pages.*\nPages that were left out.*: 1\. The log says which\.\n1 of 2 days are done\./);
    expect(log).toContain(`Not put into the forest:\n05 daily/${days[1]}.md: wikilink_not_up, it is broken`);
    expect(written()).toEqual([days[0]]);
  });

  it("leaves whole parts when it is cut off between two of them or in the middle of one, and says so with the run", async () => {
    act(diligent);
    let parts = 0;
    const results: string[] = [], done: PassCall["done"] = ({ summary }) => { if (++parts === 3) throw new Error("The power went out"); results.push(summary.split("\n")[0]!); };
    expect(await night({ done })).toMatchObject({ metrics: { pagesAdded: 14, daysLeft: 16 }, problem: { key: "The pass went into the forest in part, and then it could not go on. {reason}", params: { reason: "The power went out" } } });
    expect([results, written()]).toEqual([["Added 7 pages, changed 0 and took out 0.", "Added 14 pages, changed 0 and took out 0."], days.slice(0, 14)]);
    // The next night goes on with the next day.
    rmSync(join(bin, "given")); await night();
    expect([json("given")[0][0], written()]).toEqual([days[14], days]);
  }, 60_000);

  it("is a failure only when two nights in a row bring nothing", async () => {
    passes = new ForestPasses(db, undefined, { lockSeconds: 0.2, calls: 2 });
    act('for (let at = 0; at < 4; at++) await use("list", {}); end("I looked around.");');
    const first = await night(), second = await night();
    expect(first).toMatchObject({ summary: "The pass came to its limit before anything was finished, so nothing was put into the forest. It tries again the next time.\n0 of 30 days are done. It goes on the next time.", metrics: { daysLeft: 30 } });
    expect([first!.problem, second!.problem]).toEqual([undefined, { key: "The pass came to its limit before anything was finished, {count} nights in a row. Choose another model for this step, or look at its log.", params: { count: 2 } }]);
    passes = new ForestPasses(db, undefined, { lockSeconds: 0.2 }); act(diligent);
    expect((await night())!.problem).toBeUndefined();
  }, 60_000);

  it("does not ask about days that the page of the day names whole, or that an earlier version has filed", async () => {
    for (const day of days.slice(2)) page(`05 daily/${day}.md`, `Said. Raw: \`06 istm/solum/${day}.jsonl\`, lines 1–1.\n`);
    page(`05 daily/${days[1]}.md`, `Said. Raw: \`06 istm/solum/${days[1]}.jsonl\`, lines 2–3.\n`);
    act(diligent); await night();
    expect(json("given")).toEqual([[days[0], days[1]]]);
  });
});

describe.skipIf(!python)("a stop in the middle", () => {
  /** Another process does the last part of a pass and dies at the given call to the file system. */
  async function dieAt(at: number): Promise<boolean> {
    const script = join(dir, "die.mjs");
    writeFileSync(script, `
      import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
      let left = ${at};
      for (const name of ["renameSync", "openSync", "writeSync", "mkdirSync", "unlinkSync", "rmSync", "writeFileSync", "fsyncSync"]) { const real = fs[name]; fs[name] = (...args) => { if (left-- === 0) { if (name === "writeSync") real(args[0], args[1], 0, 3); process.kill(process.pid, "SIGKILL"); } return real(...args); }; }
      syncBuiltinESMExports();
      const { ForestUndo, snapshot, changesBetween } = await import(${JSON.stringify(join(import.meta.dirname, "../../dist/memory/forestCopy.js"))});
      const real = ${JSON.stringify(root)}, copy = ${JSON.stringify(join(dir, "copy"))}, before = await snapshot(real), changes = changesBetween(before, await snapshot(copy));
      left = ${at};
      new ForestUndo(${JSON.stringify(join(dir, "workspace"))}).put(real, copy, changes, undefined, () => {});`);
    const child = spawn(process.execPath, ["--no-warnings", script], { stdio: "inherit" }), [code] = await once(child, "exit");
    return code === 0;
  }

  it("puts every page back as it was at the next start, wherever it was, or keeps all of it", async () => {
    page("04 stm/gone.md", "GOES\n"); chmodSync(file("04 stm/gone.md"), 0o640); page("04 stm/old/last.md", "LAST\n");
    cpSync(root, join(dir, "copy"), { recursive: true });
    const copy = join(dir, "copy");
    writeFileSync(join(copy, "04 stm/kiln.md"), "NEW KILN\n"); rmSync(join(copy, "04 stm/gone.md")); rmSync(join(copy, "04 stm/old"), { recursive: true }); mkdirSync(join(copy, "04 stm/deep/er"), { recursive: true }); writeFileSync(join(copy, "04 stm/deep/er/new.md"), "NEW\n");
    writeFileSync(join(copy, ".forest/moves.jsonl"), '{"from":"x"}\n{"from":"y"}\n');
    cpSync(root, join(dir, "saved"), { recursive: true });
    const before = everything(), folders = () => readdirSync(root, { recursive: true, encoding: "utf8" }).filter((name) => statSync(join(root, name)).isDirectory() && name !== ".forest/locks").sort(), dirs = folders();
    const after = { ...before, ...everything(copy) };
    delete after["04 stm/gone.md"]; delete after["04 stm/old/last.md"];
    let at = 0, taken = 0;
    for (; !(await dieAt(at)); at++) {
      const cutOff = passes.unfinished !== undefined, undo = new ForestUndo(join(dir, "workspace"));
      // As `recover` does, without the programs for the lock.
      undo.takeBack(); undo.tidy();
      if (cutOff) taken++;
      const now = everything();
      // Before the last step nothing stays, and after it everything does.
      expect([before, after], `stop ${at}`).toContainEqual(now);
      if (cutOff) { expect(now, `stop ${at}`).toEqual(before); expect(folders()).toEqual(dirs); expect(statSync(file("04 stm/gone.md")).mode & 0o777).toBe(0o640); }
      expect([passes.unfinished, leftovers()], `stop ${at}`).toEqual([undefined, []]);
      if (now["04 stm/kiln.md"] === after["04 stm/kiln.md"]) { rmSync(root, { recursive: true }); cpSync(join(dir, "saved"), root, { recursive: true }); chmodSync(file("04 stm/gone.md"), 0o640); }
    }
    expect(at).toBeGreaterThan(25); expect(taken).toBeGreaterThan(15);
    expect(everything()).toEqual(after); expect(existsSync(file("04 stm/old"))).toBe(false);
  }, 60_000);

  it("leaves alone what somebody has written since, and says so", async () => {
    cpSync(root, join(dir, "copy"), { recursive: true });
    writeFileSync(join(dir, "copy/04 stm/kiln.md"), "NEW KILN\n"); writeFileSync(join(dir, "copy/04 stm/bowl.md"), "NEW\n");
    let at = 0;
    do { await passes.recover(); await dieAt(at++); } while (!(passes.unfinished && existsSync(file("04 stm/bowl.md")) && readFileSync(file("04 stm/bowl.md"), "utf8") === "NEW\n" && existsSync(file("04 stm/kiln.md"))));
    writeFileSync(file("04 stm/bowl.md"), "MINE");
    // A drive that is not there.
    renameSync(root, root + " away");
    await expect(passes.recover()).rejects.toThrow("the forest is not there to put its pages back");
    expect(await passes.recover().catch(() => passes.unfinished)).toBe(root);
    // Another forest at the same place.
    cpSync(root + " away", root, { recursive: true });
    await expect(passes.recover()).rejects.toThrow("is not there to put its pages back");
    rmSync(root, { recursive: true }); renameSync(root + " away", root);
    expect(passes.giveUp()).toBeUndefined();
    expect(await passes.recover()).toEqual({ left: ["04 stm/bowl.md"], kept: [] }); expect(passes.kept).toBeUndefined();
    expect([readFileSync(file("04 stm/bowl.md"), "utf8"), readFileSync(file("04 stm/kiln.md"), "utf8")]).toEqual(["MINE", "# Kiln\n\nIt is blue.\n"]);
  });

  it("gives up on a forest that is gone, and keeps what would have gone back", async () => {
    cpSync(root, join(dir, "copy"), { recursive: true }); writeFileSync(join(dir, "copy/04 stm/kiln.md"), "NEW KILN\n");
    let at = 0;
    while (!passes.unfinished) await dieAt(at++);
    rmSync(root, { recursive: true });
    const folder = passes.giveUp()!;
    expect([passes.unfinished, readFileSync(join(folder, "before/0"), "utf8")]).toEqual([undefined, "# Kiln\n\nIt is blue.\n"]);
    expect([folder.startsWith(passes.kept!), passes.kept]).toEqual([true, join(dir, "workspace/forest/kept")]);
  });

  it("keeps what an editor writes into the old file while the new one is put in place", async () => {
    cpSync(root, join(dir, "copy"), { recursive: true }); writeFileSync(join(dir, "copy/04 stm/kiln.md"), "NEW KILN\n");
    const script = join(dir, "late.mjs");
    writeFileSync(script, `
      import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
      const page = ${JSON.stringify(file("04 stm/kiln.md"))}, open = fs.openSync(page, "a"), real = fs.openSync;
      // The old file has been moved aside by then. An editor that has it open writes into it all the same.
      fs.openSync = (path, ...rest) => { if (path === page && rest[0] === "wx") { fs.writeSync(open, "MY EDIT"); fs.openSync = real; syncBuiltinESMExports(); } return real(path, ...rest); };
      syncBuiltinESMExports();
      const { ForestUndo, snapshot, changesBetween } = await import(${JSON.stringify(join(import.meta.dirname, "../../dist/memory/forestCopy.js"))});
      try { new ForestUndo(${JSON.stringify(join(dir, "workspace"))}).put(${JSON.stringify(root)}, ${JSON.stringify(join(dir, "copy"))}, changesBetween(await snapshot(${JSON.stringify(root)}), await snapshot(${JSON.stringify(join(dir, "copy"))})), undefined, () => {}); }
      catch (error) { console.log(error.message); }`);
    const said = execFileSync(process.execPath, ["--no-warnings", script], { encoding: "utf8" });
    expect(said).toMatch("Somebody else wrote into 04 stm/kiln.md at the very moment");
    expect([readFileSync(file("04 stm/kiln.md"), "utf8"), readFileSync(/What they wrote is in (.*)\.$/m.exec(said)![1]!, "utf8"), passes.unfinished]).toEqual(["# Kiln\n\nIt is blue.\n", "# Kiln\n\nIt is blue.\nMY EDIT", undefined]);
  });

  /** Puts two changed pages, a new one and one that goes in place, lets `meanwhile` work before the end is written down, and takes all of it back. */
  async function backAfter(meanwhile: (aside: string) => void) {
    page("04 stm/old/last.md", "LAST\n");
    const copy = join(dir, "copy"), undo = new ForestUndo(join(dir, "workspace"));
    cpSync(root, copy, { recursive: true });
    writeFileSync(join(copy, "04 stm/kiln.md"), "NEW KILN\n"); mkdirSync(join(copy, "04 stm/new")); writeFileSync(join(copy, "04 stm/new/bowl.md"), "NEW\n"); rmSync(join(copy, "04 stm/old"), { recursive: true });
    const changes = changesBetween(await snapshot(root), await snapshot(copy));
    expect(changes.map(({ path }) => path)).toEqual(["04 stm/kiln.md", "04 stm/new/bowl.md", "04 stm/old/last.md"]);
    let error: Error | undefined;
    try { undo.put(root, copy, changes, undefined, () => { meanwhile(file(`.forest/${readdirSync(file(".forest")).find((name) => name.startsWith("solum-aside"))!}`)); throw new Error("cut off"); }); } catch (thrown) { error = thrown as Error; }
    expect(undo.standing()).toBeUndefined();
    const kept = Object.fromEntries((undo.keptIn() ? readdirSync(undo.keptIn()!) : []).map((name) => [name.replace(/^\w+-\d+-/, ""), readFileSync(join(undo.keptIn()!, name), "utf8")]));
    return { error: error!.message, kept };
  }

  it("keeps the page from before the pass when somebody has written over the new one, and what was written into the old one", async () => {
    const { error, kept } = await backAfter((aside) => { writeFileSync(file("04 stm/kiln.md"), "THEIR NEW PAGE\n"); writeFileSync(join(aside, "2"), "LAST\nAND MORE\n"); });
    expect(error).toMatch(/^Somebody else wrote into 04 stm\/old\/last\.md at the very moment/);
    expect(kept).toEqual({ "before 04 stm - kiln.md": "# Kiln\n\nIt is blue.\n", "theirs 04 stm - old - last.md": "LAST\nAND MORE\n" });
    expect([readFileSync(file("04 stm/kiln.md"), "utf8"), readFileSync(file("04 stm/old/last.md"), "utf8"), existsSync(file("04 stm/new"))]).toEqual(["THEIR NEW PAGE\n", "LAST\n", false]);
    expect(readdirSync(file(".forest")).filter((name) => name.startsWith("solum"))).toEqual([]);
  });

  it("follows no link and does not get stuck when a folder is something else by now", async () => {
    const outside = join(dir, "outside");
    const { error, kept } = await backAfter(() => { renameSync(file("04 stm"), outside); symlinkSync(outside, file("04 stm")); });
    expect([error, kept]).toEqual(["cut off", { "before 04 stm - kiln.md": "# Kiln\n\nIt is blue.\n", "before 04 stm - old - last.md": "LAST\n" }]);
    expect([readFileSync(join(outside, "kiln.md"), "utf8"), readdirSync(outside).sort()]).toEqual(["NEW KILN\n", ["kiln.md", "new"]]);
    // Nothing goes through it on the way in either.
    const undo = new ForestUndo(join(dir, "workspace"));
    expect(() => undo.put(root, join(dir, "copy"), [{ path: "04 stm/x.md", before: null, after: "x" }], undefined, () => {})).toThrow("There is a link in the forest, and Solum does not follow links there: 04 stm/x.md");
    await expect(go()).rejects.toThrow("There is a link in the forest");
    renameSync(file(".forest"), join(dir, "state")); symlinkSync(join(dir, "state"), file(".forest"));
    await expect(snapshot(root)).rejects.toThrow("does not follow links there: .forest");
  });

  it("leaves a file that stands where a folder was", async () => {
    const { kept } = await backAfter(() => { writeFileSync(file("04 stm/old"), "A FILE"); });
    expect([readFileSync(file("04 stm/old"), "utf8"), kept, readFileSync(file("04 stm/kiln.md"), "utf8")]).toEqual(["A FILE", { "before 04 stm - old - last.md": "LAST\n" }, "# Kiln\n\nIt is blue.\n"]);
  });

  it("loses no edit that is saved at the very moment when the pages are put in place", () => {
    cpSync(root, join(dir, "copy"), { recursive: true }); writeFileSync(join(dir, "copy/04 stm/kiln.md"), "NEW KILN\n");
    const undo = new ForestUndo(join(dir, "workspace")), hash = (text: string) => execFileSync(python, ["-c", "import hashlib,sys;print(hashlib.sha256(sys.argv[1].encode()).hexdigest())", text], { encoding: "utf8" }).trim();
    const change = [{ path: "04 stm/kiln.md", before: hash("# Kiln\n\nIt is blue.\n"), after: hash("NEW KILN\n") }];
    const place = undo.put.bind(undo, root, join(dir, "copy"), change, undefined);
    expect(() => place(() => { throw new Error("cannot be written down"); })).toThrow("cannot be written down");
    expect([readFileSync(file("04 stm/kiln.md"), "utf8"), undo.standing()]).toEqual(["# Kiln\n\nIt is blue.\n", undefined]);
    writeFileSync(file("04 stm/kiln.md"), "MY EDIT");
    expect(() => place(() => {})).toThrow("Somebody else has changed the forest");
    expect([readFileSync(file("04 stm/kiln.md"), "utf8"), undo.standing()]).toEqual(["MY EDIT", undefined]);
  });
});

describe.skipIf(!python)("who keeps the forest", () => {
  it("takes it over from another agent only by a yes to that, and only as it was shown", async () => {
    const agent = new ForestAgent(db);
    setup("solum", "Solum", { keeper: "nobody" }); setup("fern", "Fern", { keeper: "this", when: "23:30", conversations: "none", earlier: null });
    // Somebody has written the answers anew, so it is not what the user has set up.
    await expect(agent.previewKeeper()).rejects.toThrow("not the forest any more");
    const answers = { root, name: "solum", main: true, conversations: "all", earlier: false, keeper: "nobody" } as const;
    await agent.apply(answers, (await agent.preview(answers)).digest);
    const { key } = agent.info()!, preview = await agent.previewKeeper();
    expect(preview).toEqual({ from: { id: "fern", name: "Fern", when: "23:30" }, changes: [".forest/setup/fern.json: keeper other", ".forest/setup/solum.json: keeper this"], digest: expect.any(String) });
    await expect(agent.keep(preview.digest)).rejects.toThrow("Fern keeps this forest. Taking that over needs a yes of its own.");
    await expect(agent.keep(preview.digest, "someone")).rejects.toThrow("yes of its own");
    setup("fern", "Fern", { keeper: "this", when: "later", conversations: "none", earlier: null });
    await expect(agent.keep(preview.digest, "fern")).rejects.toThrow("Stale preview");
    expect(agent.keepers().map(({ id }) => id)).toEqual(["fern"]);
    const next = await agent.keep((await agent.previewKeeper()).digest, "fern");
    expect([next.keeper, next.key, agent.keepers().map(({ id }) => id), agent.readerOf(root)]).toEqual(["this", key, ["solum"], "solum"]);
    expect(JSON.parse(readFileSync(file(".forest/setup/fern.json"), "utf8")).answers).toEqual({ conversations: "none", earlier: null, keeper: "other", main: "yes", when: null });
    // The answers of the setup can say again that somebody else does. To begin once more is no yes to the passes from before.
    const yes = yesTo(info(), "filing", "claude");
    expect(passes.allowed("filing", { modelId: "claude", yes })).toBe(true);
    await agent.apply(answers, (await agent.preview(answers)).digest);
    await expect(go()).rejects.toThrow("Solum does not keep this forest");
    await agent.keep((await agent.previewKeeper()).digest);
    await expect(passes.pass({ pass: "filing", settings: { modelId: "claude", yes } })).rejects.toThrow("Your yes was to something else");
  });

  it("is only for the main agent, and one at a time", async () => {
    const agent = new ForestAgent(db);
    setup("fern", "Fern", { keeper: "this" }); setup("moss", "Moss", { keeper: "this" });
    await expect(agent.previewKeeper()).rejects.toThrow("More than one agent");
    rmSync(file(".forest/setup/moss.json"));
    const answers = { root, name: "solum", main: false, conversations: "all", earlier: false, keeper: "other" } as const;
    await agent.apply(answers, (await agent.preview(answers)).digest);
    await expect(agent.previewKeeper()).rejects.toThrow("Only your main agent can keep the forest");
  });

  it("counts the answer Another agent when no agent is written down as its keeper", async () => {
    const agent = new ForestAgent(db);
    const answers = { root, name: "solum", main: true, conversations: "all", earlier: false, keeper: "other" } as const;
    await agent.apply(answers, (await agent.preview(answers)).digest);
    // Nobody wrote itself down there, yet the user said that another agent keeps it.
    expect([agent.keeperState(), passes.keeper()]).toEqual([{ self: false, other: true }, { self: false, other: true }]);
    await expect(go()).rejects.toThrow("Another agent keeps this forest now, so Solum does not. Only one agent may do that.");
    const preview = await agent.previewKeeper();
    expect(preview.from).toEqual({ id: ANOTHER_KEEPER });
    expect(preview.recent).toBeUndefined();
    await expect(agent.keep(preview.digest)).rejects.toThrow("Another agent keeps this forest. Taking that over needs a yes of its own.");
    await expect(agent.keep(preview.digest, "solum")).rejects.toThrow("Another agent keeps this forest. Taking that over needs a yes of its own.");
    const next = await agent.keep(preview.digest, ANOTHER_KEEPER);
    expect([next.keeper, agent.keeperState(), passes.keeper()]).toEqual(["this", { name: "Solum", self: true }, { name: "Solum", self: true }]);
  });

  it("names the record of yesterday from somebody else before it takes over, whatever was answered", async () => {
    const agent = new ForestAgent(db);
    const day = (offset: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul", dateStyle: "short" }).format(new Date(Date.now() + offset * 86_400_000));
    const yesterday = day(-1);
    page(`05 daily/${yesterday}.md`, `<!-- block: fern ${yesterday}T09:15 -->\n\n## 09:15 fern\n\nKept the kiln.\n`);
    const answers = { root, name: "solum", main: true, conversations: "all", earlier: false, keeper: "nobody" } as const;
    await agent.apply(answers, (await agent.preview(answers)).digest);
    expect(agent.keeperState()).toBeUndefined();
    const preview = await agent.previewKeeper();
    expect(preview.recent).toEqual({ day: yesterday, by: "fern", when: "yesterday" });
    expect(preview.from).toEqual({ id: ANOTHER_KEEPER });
    await expect(agent.keep(preview.digest)).rejects.toThrow("Another agent keeps this forest. Taking that over needs a yes of its own.");
    // A record of a later night comes in before Solum takes it over, so what was shown is no longer what it would do.
    const today = day(0);
    page(`05 daily/${today}.md`, `- ${today} 10:00 — noted by fern\n`);
    await expect(agent.keep(preview.digest, ANOTHER_KEEPER)).rejects.toThrow("Stale preview");
    const next = await agent.keep((await agent.previewKeeper()).digest, ANOTHER_KEEPER);
    expect(next.keeper).toBe("this");
  });

  it("does not take Solum's own record, an old one or a page without an author as somebody else keeping it", async () => {
    const agent = new ForestAgent(db);
    const day = (offset: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul", dateStyle: "short" }).format(new Date(Date.now() + offset * 86_400_000));
    page(`05 daily/${day(-1)}.md`, `<!-- block: solum ${day(-1)}T09:15 -->\n\nOwn record.\n`);
    page(`05 daily/${day(0)}.md`, "Somebody wrote this without a name.\n");
    page(`05 daily/${day(-9)}.md`, `<!-- block: fern ${day(-9)}T09:15 -->\n\nOld one.\n`);
    const answers = { root, name: "solum", main: true, conversations: "all", earlier: false, keeper: "nobody" } as const;
    await agent.apply(answers, (await agent.preview(answers)).digest);
    const preview = await agent.previewKeeper();
    expect([preview.recent, preview.from]).toEqual([undefined, undefined]);
    expect((await agent.keep(preview.digest)).keeper).toBe("this");
  });
});
