import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Conversations } from "../db/conversations.js";
import { OneDb } from "../db/oneDb.js";
import { ForestAgent, type ForestAnswers } from "./forestAgent.js";

let dir: string, root: string, answers: ForestAnswers, db: OneDb, chats: Conversations, agent: ForestAgent, now: Date;
/** How far it goes on with each message. It can also go back. */
let clock = 1000, agentId = "solum";
/** Everything that was asked of the forest. */
let asked: string[][], sent: Record<string, string>[][], readToEnd: boolean, changed: string[], questions: { key: string; question: string }[], onIntake: () => unknown, onIndex: () => unknown, answered = 0;
/** What `forest setup` keeps about the answers, with the time of them. */
function record(folder = root) {
  mkdirSync(join(folder, ".forest", "setup"), { recursive: true });
  writeFileSync(join(folder, ".forest", "setup", "solum.json"), JSON.stringify({ answered_at: ++answered }));
}

// Shapes as printed by `forest --json` 1.0.0b6.
const run = vi.fn(async (args: string[]) => {
  asked.push(args);
  switch (args[0]) {
    case "setup": if (!args.includes("--dry-run")) record(args.find((arg) => arg.startsWith("--root="))!.slice(7)); return questions.length ? { next: "ask_owner", questions, written: false }
      : { next: "done", agent: { id: agentId, name: "Solum" }, new: true, changed, dry_run: args.includes("--dry-run"), todo: [] };
    case "intake": {
      const file = args.find((arg) => arg.startsWith("--transcript="))!.slice(13);
      if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
      sent.push(readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line)));
      await onIntake();
      return { ok: true, files: [{ read_to_end: readToEnd, transcript: "solum.jsonl" }] };
    }
    case "doctor": return { result: "todo", checks: [{ name: "turns", state: "todo", evidence: "no phrase yet", next: "run", command: "forest …" }], ...(args.includes("--phrase") && { phrase: "forest doctor phrase a b c" }) };
    case "index": await onIndex(); return { ok: true };
    default: return { ok: true };
  }
});

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "solum-forest-agent-"))); root = join(dir, "made up"); db = new OneDb({ workspaceDir: join(dir, "workspace") });
  now = new Date("2026-12-29T10:00:00Z"); chats = new Conversations(db, () => now); agent = new ForestAgent(db, run, async () => "1.0.0b6");
  asked = []; sent = []; readToEnd = true; changed = ["a new forest"]; questions = []; onIntake = onIndex = () => {}; clock = 1000;
  answers = { root, name: "Solum", main: false, conversations: "all", earlier: false, keeper: "nobody", timezone: "Asia/Seoul" };
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

function say(message: string, { onDevice = false, chat, apart }: { onDevice?: boolean; chat?: string; apart?: boolean } = {}) {
  if (clock) now = new Date(now.getTime() + clock);
  return chats.add(chat, { message, reply: `re ${message}`, modelUsed: "claude", onDevice, apart, context: [], files: [] })!.id;
}
const setUp = async (change: Partial<ForestAnswers> = {}) => agent.apply({ ...answers, ...change }, (await agent.preview({ ...answers, ...change })).digest);
const words = () => sent.flat().map(({ role, text }) => `${role}: ${text}`);
const handOver = () => existsSync(join(dir, "workspace", "forest")) ? readdirSync(join(dir, "workspace", "forest")) : [];

describe("setup", () => {
  it("shows what would be written, and writes only exactly that", async () => {
    const preview = await agent.preview({ ...answers, name: "  Solum  " });
    expect(preview).toEqual({ isNew: true, agent: { id: "solum", name: "Solum" }, changes: ["a new forest"], digest: expect.any(String) });
    expect(asked).toEqual([["setup", "--json", `--root=${root}`, "--as=Solum", "--main=no", "--conversations=all", "--earlier=no", "--keeper=nobody", "--timezone=Asia/Seoul", "--dry-run"]]);
    // Another answer, or another state of the folder.
    await expect(agent.apply({ ...answers, main: true }, preview.digest)).rejects.toThrow("Stale preview");
    changed = ["something else"];
    await expect(agent.apply(answers, preview.digest)).rejects.toThrow("Stale preview");
    expect(asked.every((args) => args.includes("--dry-run"))).toBe(true);
    expect([agent.info(), agent.readerOf(root)]).toEqual([undefined, undefined]);

    changed = ["a new forest"];
    expect(await agent.apply(answers, preview.digest)).toEqual({ dir: root, real: root, id: "solum", name: "Solum", main: false, conversations: "all", keeper: "nobody", after: 0, began: 0, key: expect.any(String), record: expect.any(String) });
    expect(asked.slice(-2).map((args) => [args[0], args.includes("--dry-run")])).toEqual([["setup", false], ["index", false]]);
    expect([agent.readerOf(root + "/"), agent.readerOf(join(dir, "other"))]).toEqual(["solum", undefined]);
  });

  it("answers no question of its own, and takes no answer as an option", async () => {
    questions = [{ key: "mood", question: "How are you?" }];
    await expect(agent.preview(answers)).rejects.toThrow("asks something else first: How are you?");
    await expect(agent.preview({ ...answers, root: "forest" })).rejects.toThrow("whole path");
    await expect(agent.preview({ ...answers, name: " " })).rejects.toThrow("80 characters");
    questions = [];
    await agent.preview({ ...answers, name: "--root=/etc", conversations: "none" });
    expect(asked.at(-1)).toContain("--as=--root=/etc");
    expect(asked.at(-1)!.some((arg) => arg.startsWith("--earlier"))).toBe(false);
    await expect(agent.doctor()).rejects.toThrow("not an agent");
  });

  it("takes no agent ID that could lead to another file", async () => {
    try {
      for (agentId of ["../solum", "a/b", "", ".", "Solum"]) { await expect(setUp()).rejects.toThrow("does not take"); expect(agent.info()).toBeUndefined(); }
    } finally { agentId = "solum"; }
  });

  it("gives the checks of the forest, and a phrase only when asked", async () => {
    await setUp();
    expect(await agent.doctor()).toEqual({ result: "todo", checks: [{ name: "turns", state: "todo", evidence: "no phrase yet" }] });
    expect(asked.at(-1)).toEqual(["doctor", "--json", `--root=${root}`, "--as=Solum", "--doors=commands"]);
    expect((await agent.doctor(true)).phrase).toBe("forest doctor phrase a b c");
  });
});

describe("chats", () => {
  it("brings each message with its answer once, as who said it, and leaves no file", async () => {
    say("before");
    await setUp();
    const chat = say("one"); say("two", { chat }); say("mine alone", { onDevice: true });
    expect(agent.waiting()).toBe(2);
    expect(await agent.bring()).toBe(2);
    expect(sent).toEqual([[
      { at: expect.any(String), session: chat, role: "owner", text: "one", id: expect.stringMatching(/^2@2026-12-29T.*:u$/) }, { at: expect.any(String), session: chat, role: "agent", text: "re one", id: expect.stringMatching(/^2@2026-12-29T.*:a$/) },
      { at: expect.any(String), session: chat, role: "owner", text: "two", id: expect.stringMatching(/^3@2026-12-29T.*:u$/) }, { at: expect.any(String), session: chat, role: "agent", text: "re two", id: expect.stringMatching(/^3@2026-12-29T.*:a$/) },
    ]]);
    // Found from then on.
    expect(asked.at(-1)![0]).toBe("index");
    expect([handOver(), agent.waiting(), await agent.bring(), sent.length]).toEqual([[], 0, 0, 1]);
    // Neither does what was kept here in a chat that goes on without that.
    say("private", { chat, onDevice: true });
    expect(await agent.bring()).toBe(0);
    say("three", { chat }); await agent.bring();
    expect(words().slice(-2)).toEqual(["owner: three", "agent: re three"]);
    expect(words().join()).not.toMatch(/before|private|mine alone/);
  });

  it("leaves out what went under a profile with a memory of its own, until the user marks the chat", async () => {
    await setUp();
    say("open"); const own = say("own", { apart: true });
    await agent.bring(); expect(words()).toEqual(["owner: open", "agent: re open"]);
    await setUp({ conversations: "asked" });
    say("also own", { apart: true, chat: own }); chats.update(own, { forest: true });
    await agent.bring(); expect(words().slice(2)).toContain("owner: also own");
  });

  it("brings none, only the marked ones, or also those from before, as the user has answered", async () => {
    const old = say("old");
    await setUp({ conversations: "none" }); say("during none");
    expect([agent.waiting(), await agent.bring(), sent]).toEqual([0, 0, []]);
    // What was said while nothing went there stays out.
    await setUp({ conversations: "asked" });
    const marked = say("marked"); say("not marked");
    expect(await agent.bring()).toBe(0);
    chats.update(marked, { forest: true }); chats.update(old, { forest: true });
    await agent.bring();
    expect(words()).toEqual(["owner: marked", "agent: re marked"]);
    chats.update(marked, { forest: false }); say("later", { chat: marked });
    expect(await agent.bring()).toBe(0);
    await setUp({ conversations: "all", earlier: true });
    await agent.bring();
    expect(words().filter((line) => line.startsWith("owner"))).toEqual(["marked", "old", "during none", "not marked", "later"].map((text) => `owner: ${text}`));
  });

  it("never takes what was said in another app as said to Solum, also not when the chat is marked or goes on here", async () => {
    chats.bring("old", { from: "chatgpt", id: "x", title: "Old", createdAt: "2024-01-01T00:00:00.000Z", updatedAt: "2024-01-01T00:00:00.000Z", turns: [{ message: "OLD", reply: "OLD", modelUsed: "ChatGPT", context: [], files: [], createdAt: "2024-01-01T00:00:00.000Z" }] });
    await setUp({ conversations: "asked", earlier: true }); chats.update("old", { forest: true });
    expect(agent.waiting()).toBe(0);
    say("here", { chat: "old" }); await agent.bring();
    expect(words()).toEqual(["owner: here", "agent: re here"]);
  });

  it("goes on from where it was after a change of another answer", async () => {
    await setUp(); say("waits");
    await setUp({ main: true });
    expect(await agent.bring()).toBe(1);
  });

  it("keeps what the forest did not take for the next time, and says why", async () => {
    await setUp(); say("one"); readToEnd = false;
    await expect(agent.bring()).rejects.toThrow("not taken every message");
    expect([agent.problem?.message, agent.waiting(), handOver()]).toEqual([expect.stringContaining("not taken"), 1, []]);
    run.mockRejectedValueOnce(new Error("Memory Forest: busy"));
    await expect(agent.bring()).rejects.toThrow("busy");
    readToEnd = true;
    expect([await agent.bring(), agent.problem]).toEqual([1, undefined]);
    expect(sent[0]).toEqual(sent[1]);
  });

  it("stops when the user leaves, also in the middle of it", async () => {
    await setUp();
    for (let i = 0; i < 201; i++) say(`m${i}`);
    onIntake = () => { agent.leave(); };
    const [first, second] = [agent.bring(), agent.bring()];
    expect([await first, await second, sent.map((lines) => lines.length)]).toEqual([200, 200, [400]]);
    expect([agent.info(), agent.waiting(), await agent.bring(), agent.leave()]).toEqual([undefined, 0, 0, false]);
  });
});

describe("consent", () => {
  it.each([1000, 0, -60_000])("lets in only what was allowed when it was written, also after the answer has become all (clock %d)", async (each) => {
    clock = each;
    await setUp({ conversations: "asked" });
    const marked = say("marked"); say("not marked"); chats.update(marked, { forest: true });
    await setUp({ conversations: "all" });
    say("new");
    // What the user had marked still waits to come in. What nobody has marked is from before the new answer.
    expect(agent.waiting()).toBe(2);
    await agent.bring();
    expect(words().filter((line) => line.startsWith("owner"))).toEqual(["owner: marked", "owner: new"]);

    clock = 1000;
    // The other way round, what waits needs a mark from now on.
    say("waits"); await setUp({ conversations: "asked" });
    expect(agent.waiting()).toBe(0);
    say("again", { chat: marked }); await setUp({ conversations: "all" }); await setUp({ conversations: "asked" });
    expect([agent.waiting(), await agent.bring()]).toEqual([1, 1]);
    expect(words().at(-1)).toBe("agent: re again");
  });

  it("does not let in what is from before by an answer that is taken back", async () => {
    say("old"); await setUp({ earlier: true });
    expect(agent.waiting()).toBe(1);
    say("since"); await setUp({ earlier: false });
    expect([await agent.bring(), words()[0]]).toEqual([1, "owner: since"]);
  });

  it("forgets the marks with the forest that they were for", async () => {
    await setUp({ conversations: "asked", earlier: true });
    const marked = say("marked"), again = async () => { await setUp({ conversations: "asked", earlier: true }); return [agent.waiting(), !!chats.get(marked)!.forest]; };
    const mark = () => chats.update(marked, { forest: true });
    mark(); expect(agent.waiting()).toBe(1);
    agent.leave(); expect(await again()).toEqual([0, false]);
    mark(); await setUp({ conversations: "none" }); expect(await again()).toEqual([0, false]);
    mark(); answers.root = join(dir, "another"); expect(await again()).toEqual([0, false]);
    // As after a restore, which takes only the setting out.
    mark(); db.sqlite.exec("DELETE FROM settings"); agent.start(); expect(await again()).toEqual([0, false]);
  });

  it("does not come back after the user has left while it was being set up", async () => {
    for (const newer of [() => agent.leave(), () => agent.begin(), () => setUp({ root: join(dir, "newer") })]) {
      await setUp(); let once = true;
      onIndex = async () => { if (once) { once = false; await newer(); } };
      const before = agent.info();
      await expect(setUp({ conversations: "asked" })).rejects.toThrow("something else was chosen meanwhile");
      expect(agent.info()?.conversations).toBe(agent.info() && before?.conversations);
    }
    expect(agent.info()?.dir).toBe(join(dir, "newer"));
    agent.leave(); onIndex = () => agent.leave();
    await expect(setUp()).rejects.toThrow("something else"); expect(agent.info()).toBeUndefined();
  });

  it("sends nothing to another forest that is at the same place, and does not read it as its agent", async () => {
    await setUp(); say("one");
    const swaps: [string, () => void, () => void][] = [
      ["another folder", () => { renameSync(root, root + " away"); mkdirSync(root); }, () => { rmSync(root, { recursive: true }); renameSync(root + " away", root); }],
      ["another forest", () => { renameSync(root, root + " away"); record(); }, () => { rmSync(root, { recursive: true }); renameSync(root + " away", root); }],
      ["other answers", () => { cpSync(root, root + " kept", { recursive: true }); record(); }, () => { rmSync(root, { recursive: true }); renameSync(root + " kept", root); }],
      ["a link", () => { renameSync(root, root + " away"); symlinkSync(root + " away", root, "junction"); }, () => { rmSync(root); renameSync(root + " away", root); }],
      ["nothing", () => renameSync(root, root + " away"), () => renameSync(root + " away", root)],
    ];
    for (const [what, swap, back] of swaps) {
      swap(); asked = [];
      await expect(agent.bring(), what).rejects.toThrow("not the forest any more");
      await expect(agent.doctor(), what).rejects.toThrow("not the forest any more");
      expect([agent.readerOf(root), asked, agent.waiting()], what).toEqual([undefined, [], 1]);
      back();
      expect(agent.readerOf(root), what).toBe("solum");
    }
    expect(await agent.bring()).toBe(1);
  });

  it("gives a message another ID when its number comes back after a restore", async () => {
    await setUp(); const chat = say("one"); await agent.bring();
    db.sqlite.exec("DELETE FROM conversation_turns");
    db.sqlite.exec("DELETE FROM sqlite_sequence WHERE name = 'conversation_turns'");
    say("another", { chat }); await agent.bring();
    const [first, second] = sent.map(([line]) => line!);
    expect([first!.session, first!.id!.split("@")[0]]).toEqual([second!.session, second!.id!.split("@")[0]]);
    expect(first!.id).not.toBe(second!.id);
  });
});

describe("the hand-over", () => {
  const folder = () => join(dir, "workspace", "forest");
  it("is gone after a stop in the middle, with the next start or when the user leaves", async () => {
    await setUp(); say("raw words");
    for (const end of [() => new ForestAgent(db, run).start(), () => agent.leave()]) {
      let went = () => {}; const inside = new Promise<void>((done) => { went = done; });
      // It never comes back, as when solumd is killed.
      onIntake = () => { went(); return new Promise(() => {}); };
      const stopped = new ForestAgent(db, run); void stopped.bring(); await inside;
      expect(readFileSync(join(folder(), handOver()[0]!), "utf8")).toContain("raw words");
      end();
      expect(handOver()).toEqual([]);
    }
  });

  it("takes away only files of its own, and writes through no link", async () => {
    await setUp(); say("one");
    mkdirSync(folder()); const other = join(dir, "other"); mkdirSync(other);
    for (const file of [join(folder(), "notes.jsonl"), join(folder(), "handover.txt"), join(other, "handover-x.jsonl")]) writeFileSync(file, "mine");
    writeFileSync(join(folder(), "handover-old.jsonl"), "raw"); mkdirSync(join(folder(), "handover-folder.jsonl")); symlinkSync(join(other, "handover-x.jsonl"), join(folder(), "handover-link.jsonl"));
    agent.start();
    expect(handOver().sort()).toEqual(["handover-folder.jsonl", "handover-link.jsonl", "handover.txt", "notes.jsonl"]);
    // The file of the hand-over itself is a link to something of the user.
    symlinkSync(join(other, "handover-x.jsonl"), join(folder(), "handover-solum.jsonl"));
    expect(await agent.bring()).toBe(1);
    rmSync(folder(), { recursive: true }); symlinkSync(other, folder(), "junction");
    agent.start(); say("two");
    await expect(agent.bring()).rejects.toThrow("not a link");
    expect(readFileSync(join(other, "handover-x.jsonl"), "utf8")).toBe("mine");
    expect(readdirSync(other)).toEqual(["handover-x.jsonl"]);
  });
});
