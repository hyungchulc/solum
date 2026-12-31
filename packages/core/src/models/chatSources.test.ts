import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Conversations } from "../db/conversations.js";
import { OneDb } from "../db/oneDb.js";
import { answerChatFromWeb } from "./chatSources.js";
import { Harness } from "./harness.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

let dir: string, db: OneDb;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-chat-web-")); db = new OneDb({ workspaceDir: join(dir, "workspace") });
  vi.stubEnv("PATH", dir);
});
afterEach(() => { vi.unstubAllEnvs(); db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

/** A stand-in for Claude that searches when it may, and otherwise answers with `reply`. */
function install(reply: string, found: { answer: string; pages: object[] }, words = ["heron flight"]) {
  writeFileSync(join(dir, "claude"), `#!${process.execPath}
    const fs = require("node:fs"), web = process.argv.includes("WebSearch"), input = fs.readFileSync(0, "utf8");
    fs.writeFileSync(${JSON.stringify(dir)} + (web ? "/looked" : "/asked"), JSON.stringify({ input, args: process.argv.slice(2) }));
    if (web) for (const query of ${JSON.stringify(words)}) console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "WebSearch", input: { query } }] } }));
    console.log(JSON.stringify({ type: "result", is_error: false, result: web ? ${JSON.stringify(JSON.stringify(found))} : ${JSON.stringify(reply)} }));`);
  runnable(join(dir, "claude"));
}
const read = (name: "looked" | "asked") => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : undefined);
const page = { title: "Birds", url: "https://birds.example/heron" }, other = { title: "Rivers", url: "https://rivers.example/" };
const request = {
  message: "How far does it fly?", modelId: "claude", contextSnippets: ["PRIVATE NOTE: the nest is by the mill"], recordStats: { total: 1, tasks: 0, projects: 0, events: 0 },
  history: [{ from: "user", text: "Tell me about the heron" }, { from: "assistant", text: "Your note says: PRIVATE ANSWER" }] as const,
};
const ask = (extra: object = {}) => answerChatFromWeb(db, { ...request, history: [...request.history], ...extra });

it("searches with nothing but what the user wrote, and answers with the notes and the pages", async () => {
  new Harness(db).save("global", "PRIVATE RULE");
  install("Far [2], says `list[1]` and [7].\n```js\na[1] = b[9]\n```\nNear the mill [2].", { answer: "Herons fly far.", pages: [page, other] });
  const { reply, web, modelUsed, rules } = await ask();
  expect(read("looked")).toMatch(/Tell me about the heron.*How far does it fly\?/s);
  expect(read("looked")).not.toContain("PRIVATE");
  expect(read("asked")).toMatch(/PRIVATE NOTE.*Herons fly far\./s);
  expect(read("asked")).not.toContain("WebSearch");
  // Numbers in code are none of its business.
  expect(reply).toBe("Far [2], says `list[1]` and [?].\n```js\na[1] = b[9]\n```\nNear the mill [2].");
  expect({ web, modelUsed, rules }).toEqual({ modelUsed: "claude", rules: [expect.any(Number)],
    web: { searched: ["heron flight"], pages: [{ number: 1, cited: false, ...page }, { number: 2, cited: true, ...other }] } });
});

it("answers as usual when nothing was searched for, and leaves the answer alone", async () => {
  install("Take row [1].", { answer: "I know this.", pages: [page] }, []);
  expect(await ask()).toMatchObject({ reply: "Take row [1].", web: { searched: [], pages: [] } });
  expect(read("asked")).not.toMatch(/I know this|Findings from the web/);
});

it("asks nobody when the model cannot search or nothing may leave, and searches for no dashboard", async () => {
  install("x", { answer: "x", pages: [] });
  await expect(ask({ onDevice: true })).rejects.toThrow("leaves this computer");
  for (const modelId of ["auto", "solum-local"]) await expect(ask({ modelId })).rejects.toThrow("Choose Claude or Codex");
  expect((await ask({ message: "Build a dashboard" })).generatedDashboard).toBeDefined();
  expect([read("looked"), read("asked")]).toEqual([undefined, undefined]);
});

it("keeps the pages with the chat", () => {
  const chats = new Conversations(db), web = { searched: ["heron"], pages: [{ number: 1, cited: true, ...page }] };
  const turn = { message: "a", reply: "b", modelUsed: "claude", onDevice: false, context: [], files: [] };
  const { id } = chats.add(undefined, { ...turn, web })!;
  chats.add(id, turn);
  expect(chats.turns(id).map((item) => item.web)).toEqual([web, undefined]);
});
