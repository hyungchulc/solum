import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { Harness } from "./harness.js";
import { askModel } from "./providers.js";
import { UsageLog } from "./usage.js";
import { searchWeb } from "./webSearch.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

let dir: string, db: OneDb;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-web-")); db = new OneDb({ workspaceDir: join(dir, "workspace") });
  vi.stubEnv("PATH", dir);
});
afterEach(() => { vi.unstubAllEnvs(); db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

/** A stand-in that records how it was called and prints `events`, one to a line. */
function install(command: string, ...events: unknown[]) {
  writeFileSync(join(dir, command), `#!${process.execPath}
    const fs = require("node:fs");
    fs.writeFileSync(${JSON.stringify(join(dir, "call.json"))}, JSON.stringify({ args: process.argv.slice(2), input: fs.readFileSync(0, "utf8"),
      system: fs.existsSync("instructions.txt") ? fs.readFileSync("instructions.txt", "utf8") : "" }));
    console.log(${JSON.stringify(events.map((event) => JSON.stringify(event)).join("\n"))});`);
  runnable(join(dir, command));
}
const call = () => (existsSync(join(dir, "call.json")) ? JSON.parse(readFileSync(join(dir, "call.json"), "utf8")) as { args: string[]; input: string; system: string } : undefined);
const claude = (reply: unknown, ...tools: { name: string; input: object }[]) => install("claude", { type: "system", subtype: "init" },
  ...tools.map((tool) => ({ type: "assistant", message: { content: [{ type: "text", text: "…" }, { type: "tool_use", ...tool }] } })),
  { type: "result", is_error: false, result: typeof reply === "string" ? reply : JSON.stringify(reply), usage: { input_tokens: 9, output_tokens: 2 } });
const search = (query: string) => ({ name: "WebSearch", input: { query } });

it("lets Claude search and do nothing else, and tells what it searched for and used", async () => {
  new Harness(db).save("global", "MY PRIVATE RULE");
  const page = { title: " The  bridge ", url: "https://example.org/bridge?x=1" };
  claude({ answer: " It opened in 1937. ", pages: [page, page, { title: "", url: "https://a.example/" }, { title: "x", url: "javascript:alert(1)" }, { title: "x", url: "https://me:pw@b.example/" }, { title: "x" }, null] },
    search("bridge opening year"), search("bridge opening year"), search("bridge history"));
  expect(await searchWeb(db, { text: "When did it open?", about: [], modelId: "claude" })).toEqual({
    answer: "It opened in 1937.", searched: ["bridge opening year", "bridge history"],
    pages: [{ title: "The bridge", url: "https://example.org/bridge?x=1" }, { title: "a.example", url: "https://a.example/" }],
  });
  const { args, input, system } = call()!;
  expect(args[args.indexOf("--tools") + 1]).toBe("WebSearch");
  expect(args.slice(args.indexOf("--allowedTools"))).toEqual(["--allowedTools", "WebSearch"]);
  expect(args).toEqual(expect.arrayContaining(["--strict-mcp-config", "dontAsk", "stream-json", "--verbose"]));
  expect(input).toBe("When did it open?");
  // The rules of the user stay here, and the log does not say that they were given.
  expect(system + input).not.toContain("PRIVATE");
  expect(new UsageLog(db).list()).toMatchObject([{ model: "claude", status: "ok", inputTokens: 9 }]);
  expect(JSON.stringify(new UsageLog(db).list())).not.toMatch(/bridge|rules":\[\d/);
});

it("lets Codex search only when it is asked to", async () => {
  const answer = { type: "item.completed", item: { type: "agent_message", text: '{"answer":"Yes.","pages":[{"title":"P","url":"https://p.example/"}]}' } };
  install("codex", { type: "item.completed", item: { type: "web_search", query: "is it open" } }, answer, { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } });
  expect(await searchWeb(db, { text: "Open?", about: [], modelId: "codex" })).toMatchObject({ answer: "Yes.", searched: ["is it open"], pages: [{ url: "https://p.example/" }] });
  expect(call()!.args).toContain('web_search="live"');
  await askModel("codex", { system: "s", prompt: "p" });
  expect(call()!.args).toContain('web_search="disabled"');
  expect(call()!.args).not.toContain('web_search="live"');
  // What it thinks or plans is fine. Anything else is not, known or not, also when it has only begun.
  const searches = { type: "item.completed", item: { type: "web_search", query: "is it open" } }, end = { type: "turn.completed" };
  install("codex", { type: "thread.started" }, { type: "item.started", item: { type: "web_search" } }, ...["reasoning", "todo_list", "error"].map((type) => ({ type: "item.completed", item: { type } })), searches, answer, end);
  expect(await searchWeb(db, { text: "Open?", about: [], modelId: "codex" })).toMatchObject({ answer: "Yes.", searched: ["is it open"] });
  for (const event of [{ type: "item.completed", item: { type: "command_execution", command: "ls" } }, { type: "item.started", item: { type: "mcp_tool_call" } },
    { type: "item.completed", item: { type: "future_tool" } }, { type: "item.updated" }]) {
    install("codex", searches, event, answer, end);
    await expect(searchWeb(db, { text: "Open?", about: [], modelId: "codex" })).rejects.toThrow("something else than a search");
  }
});

it("believes no page without a search, and no answer that it cannot read", async () => {
  claude({ answer: "", pages: [] });
  expect(await searchWeb(db, { text: "Hello", about: [], modelId: "claude" })).toEqual({ answer: "", pages: [], searched: [] });
  claude({ answer: "I know it.", pages: [{ title: "Made up", url: "https://x.example/" }] });
  expect(await searchWeb(db, { text: "Hello", about: [], modelId: "claude" })).toEqual({ answer: "", pages: [], searched: [] });
  claude("no JSON", search("a"));
  await expect(searchWeb(db, { text: "Hello", about: [], modelId: "claude" })).rejects.toThrow("in a form that Solum can read");
  claude({ answer: "x", pages: [] }, { name: "Bash", input: { command: "ls" } });
  await expect(searchWeb(db, { text: "Hello", about: [], modelId: "claude" })).rejects.toThrow("something else than a search");
  const said = (type: string, ...content: object[]) => ({ type, message: { content } }), result = { type: "result", is_error: false, result: '{"answer":"Yes.","pages":[]}' };
  const looked = said("assistant", { type: "thinking" }, { type: "tool_use", name: "WebSearch", input: { query: "a" } }), got = said("user", { type: "tool_result", content: "…" });
  install("claude", looked, got, { type: "user", message: { content: "…" } }, result);
  expect(await searchWeb(db, { text: "Hello", about: [], modelId: "claude" })).toMatchObject({ answer: "Yes.", searched: ["a"] });
  install("claude", looked, got, said("assistant", { type: "future_tool_use", name: "WebSearch" }), result);
  await expect(searchWeb(db, { text: "Hello", about: [], modelId: "claude" })).rejects.toThrow("something else than a search");
});

it("asks nobody who cannot search or may not leave this computer", async () => {
  claude({ answer: "x", pages: [] });
  for (const modelId of ["auto", "solum-local", "ollama/small", "nobody"]) await expect(searchWeb(db, { text: "a", about: [], modelId })).rejects.toThrow("Choose Claude or Codex");
  await expect(searchWeb(db, { text: "a", about: [], modelId: "claude", onDevice: true })).rejects.toThrow("leaves this computer");
  await expect(askModel("ollama/small", { system: "", prompt: "a", web: true })).rejects.toThrow("Choose Claude or Codex");
  expect(call()).toBeUndefined();
});
