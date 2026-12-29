import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Conversations } from "../db/conversations.js";
import { OneDb } from "../db/oneDb.js";
import { ForestAgent, type ForestAnswers } from "./forestAgent.js";

let dir: string, db: OneDb, chats: Conversations, agent: ForestAgent, now: Date;
/** Everything that was asked of the forest. */
let asked: string[][], sent: Record<string, string>[][], readToEnd: boolean, changed: string[], questions: { key: string; question: string }[], onIntake: () => void;
const root = "/made-up/forest", answers: ForestAnswers = { root, name: "Solum", main: false, conversations: "all", earlier: false, keeper: "nobody", timezone: "Asia/Seoul" };

// Shapes as printed by `forest --json` 1.0.0b6.
const run = vi.fn(async (args: string[]) => {
  asked.push(args);
  switch (args[0]) {
    case "setup": return questions.length ? { next: "ask_owner", questions, written: false }
      : { next: "done", agent: { id: "solum", name: "Solum" }, new: true, changed, dry_run: args.includes("--dry-run"), todo: [] };
    case "intake": {
      const file = args.find((arg) => arg.startsWith("--transcript="))!.slice(13);
      if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
      sent.push(readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line)));
      onIntake();
      return { ok: true, files: [{ read_to_end: readToEnd, transcript: "solum.jsonl" }] };
    }
    case "doctor": return { result: "todo", checks: [{ name: "turns", state: "todo", evidence: "no phrase yet", next: "run", command: "forest …" }], ...(args.includes("--phrase") && { phrase: "forest doctor phrase a b c" }) };
    default: return { ok: true };
  }
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-forest-agent-")); db = new OneDb({ workspaceDir: dir });
  now = new Date("2026-12-29T10:00:00Z"); chats = new Conversations(db, () => now); agent = new ForestAgent(db, run, async () => "1.0.0b6", () => now);
  asked = []; sent = []; readToEnd = true; changed = ["a new forest"]; questions = []; onIntake = () => {};
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

function say(message: string, { onDevice = false, chat }: { onDevice?: boolean; chat?: string } = {}) {
  now = new Date(now.getTime() + 1000);
  return chats.add(chat, { message, reply: `re ${message}`, modelUsed: "claude", onDevice, context: [], files: [] })!.id;
}
const setUp = async (change: Partial<ForestAnswers> = {}) => agent.apply({ ...answers, ...change }, (await agent.preview({ ...answers, ...change })).digest);
const words = () => sent.flat().map(({ role, text }) => `${role}: ${text}`);
const handOver = () => existsSync(join(dir, "forest")) ? readdirSync(join(dir, "forest")) : [];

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
    expect(await agent.apply(answers, preview.digest)).toEqual({ dir: root, id: "solum", name: "Solum", main: false, conversations: "all", keeper: "nobody", since: now.toISOString() });
    expect(asked.slice(-2).map((args) => [args[0], args.includes("--dry-run")])).toEqual([["setup", false], ["index", false]]);
    expect([agent.readerOf(root + "/"), agent.readerOf("/made-up/other")]).toEqual(["solum", undefined]);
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

  it("gives the checks of the forest, and a phrase only when asked", async () => {
    await setUp();
    expect(await agent.doctor()).toEqual({ result: "todo", checks: [{ name: "turns", state: "todo", evidence: "no phrase yet" }] });
    expect(asked.at(-1)).toEqual(["doctor", "--json", `--root=${root}`, "--as=Solum", "--doors=commands"]);
    expect((await agent.doctor(true)).phrase).toBe("forest doctor phrase a b c");
  });
});

describe("chats", () => {
  it("brings each message with its answer once, as who said it, and leaves no file", async () => {
    say("before"); now = new Date(now.getTime() + 1000);
    await setUp();
    const chat = say("one"); say("two", { chat }); say("mine alone", { onDevice: true });
    expect(agent.waiting()).toBe(2);
    expect(await agent.bring()).toBe(2);
    expect(sent).toEqual([[
      { at: expect.any(String), session: chat, role: "owner", text: "one", id: "2:u" }, { at: expect.any(String), session: chat, role: "agent", text: "re one", id: "2:a" },
      { at: expect.any(String), session: chat, role: "owner", text: "two", id: "3:u" }, { at: expect.any(String), session: chat, role: "agent", text: "re two", id: "3:a" },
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
