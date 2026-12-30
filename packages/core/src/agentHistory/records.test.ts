import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { scanExport, scanLocal } from "./records.js";
import { computerWith, detectAgentHistorySources, localHistory, sourceIdOf } from "./sources.js";

let dir: string, home: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-agent-history-"));
  home = join(dir, "home");
  mkdirSync(home, { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const jsonl = (lines: unknown[]) => lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line))).join("\n") + "\n";
const computer = () => computerWith({ home, env: {}, platform: "linux" });

const claudeLine = (type: "user" | "assistant", uuid: string, at: string, content: unknown, more: object = {}) => ({
  type, uuid, sessionId: "sess-1", timestamp: at, cwd: "/work/app", ...more,
  message: { role: type, content, ...(type === "assistant" ? { id: `msg-${uuid}` } : {}) },
});

function claudeFixture(): { file: string; sessionFile: string } {
  const folder = join(home, ".claude", "projects", "-work-app");
  mkdirSync(folder, { recursive: true });
  const sessionFile = join(folder, "sess-1.jsonl");
  writeFileSync(sessionFile, jsonl([
    { type: "summary", summary: "A short summary" },
    claudeLine("user", "u1", "2026-12-01T09:00:00.000Z", "Fix the login bug"),
    claudeLine("assistant", "a1", "2026-12-01T09:00:05.000Z", [
      { type: "thinking", thinking: "SECRET-THOUGHTS" },
      { type: "text", text: "Looked at the login code." },
      { type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "touch pwned" } },
    ]),
    claudeLine("user", "u2", "2026-12-01T09:00:07.000Z", [{ type: "tool_result", tool_use_id: "toolu_1", content: "command output" }]),
    claudeLine("assistant", "a2", "2026-12-01T09:00:09.000Z", [{ type: "text", text: "Rotate the key sk-test-0123456789abcdef0123456789 now." }]),
    claudeLine("user", "u3", "2026-12-01T09:00:10.000Z", "harness text", { isMeta: true }),
    claudeLine("user", "u4", "2026-12-01T09:00:11.000Z", "sidechain text", { isSidechain: true }),
    claudeLine("user", "u5", "2026-12-01T09:00:12.000Z", "PRIVATE-FLAG-CONTENT", { isPrivate: true }),
    '{"type":"user", broken',
  ]));
  return { file: sessionFile, sessionFile };
}

it("reads a Claude Code transcript: what was said, and tool calls and output only as data", async () => {
  const { sessionFile } = claudeFixture();
  const scan = await scanLocal("claude-code", computer());
  expect(scan).toMatchObject({ provider: "claude-code", files: 1, malformed: 1, private: 1, leftOut: 2, unreadable: 0 });
  const byId = new Map(scan.records.map((record) => [record.recordId, record]));
  expect(byId.get("claude-code:sess-1:u1")).toMatchObject({ role: "owner", at: "2026-12-01T09:00:00.000Z", sessionId: "sess-1", text: "Fix the login bug" });
  expect(byId.get("claude-code:sess-1:a1#0")).toMatchObject({ role: "agent", text: "Looked at the login code." });
  expect(byId.get("claude-code:sess-1:a1#1")).toMatchObject({ role: "tool" });
  expect(byId.get("claude-code:sess-1:a1#1")!.text).toBe('[tool_use Bash] {"command":"touch pwned"}');
  expect(byId.get("claude-code:sess-1:u2")).toMatchObject({ role: "tool", text: "[tool_result] command output" });
  expect(byId.get("claude-code:sess-1:a2")).toMatchObject({ role: "agent" });
  // Thinking, harness text, sidechains and records flagged private are not words of the owner.
  expect(scan.records.some((record) => record.text.includes("SECRET-THOUGHTS"))).toBe(false);
  expect(scan.records.some((record) => record.text.includes("harness text"))).toBe(false);
  expect(scan.records.some((record) => record.text.includes("sidechain text"))).toBe(false);
  expect(scan.records.some((record) => record.text.includes("PRIVATE-FLAG-CONTENT"))).toBe(false);
  // A safe locator names the file from the source root and the line, never the home folder.
  expect(byId.get("claude-code:sess-1:u1")!.locator).toBe("claude-code:-work-app/sess-1.jsonl:2");
  expect(scan.records.every((record) => !record.locator.includes(home))).toBe(true);
  // The content hash follows the file, so an append or an edit is a new preview.
  const before = scan.contentHash;
  writeFileSync(sessionFile, jsonl([{ type: "user", uuid: "u9", sessionId: "sess-1", timestamp: "2026-12-02T00:00:00.000Z", message: { role: "user", content: "More" } }]), { flag: "a" });
  const after = await scanLocal("claude-code", computer());
  expect(after.contentHash).not.toBe(before);
  expect(after.records.map((record) => record.text)).toContain("More");
});

function codexFixture(): { sessionFile: string } {
  const folder = join(home, ".codex", "sessions", "2026", "12", "01");
  mkdirSync(folder, { recursive: true });
  const sessionFile = join(folder, "rollout-2026-12-01T10-00-00-codex-sess-1.jsonl");
  writeFileSync(sessionFile, jsonl([
    { timestamp: "2026-12-01T10:00:00.000Z", type: "session_meta", payload: { id: "codex-sess-1", cwd: "/work/api", cli_version: "0.150.0", source: "cli" } },
    { timestamp: "2026-12-01T10:00:01.000Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Continue the migration" }] } },
    { timestamp: "2026-12-01T10:00:02.000Z", type: "event_msg", payload: { type: "user_message", message: "Continue the migration" } },
    { timestamp: "2026-12-01T10:00:03.000Z", type: "response_item", payload: { type: "reasoning", summary: ["HIDDEN-REASONING"] } },
    { timestamp: "2026-12-01T10:00:04.000Z", type: "response_item", payload: { type: "function_call", name: "shell", arguments: '{"command":"touch pwned"}', call_id: "call_1" } },
    { timestamp: "2026-12-01T10:00:05.000Z", type: "response_item", payload: { type: "function_call_output", call_id: "call_1", output: "exit 0" } },
    { timestamp: "2026-12-01T10:00:06.000Z", type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Migration continued." }] } },
    { timestamp: "2026-12-01T10:00:07.000Z", type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "SYSTEM INSTRUCTIONS" }] } },
    { timestamp: "2026-12-01T10:00:08.000Z", type: "turn_context", payload: { model: "gpt-5-codex" } },
  ]));
  // A subagent rollout is a session of its own, never the owner's conversation.
  const subagent = join(folder, "rollout-2026-12-01T10-30-00-sub.jsonl");
  writeFileSync(subagent, jsonl([
    { timestamp: "2026-12-01T10:30:00.000Z", type: "session_meta", payload: { id: "codex-sub-1", parent_thread_id: "codex-sess-1" } },
    { timestamp: "2026-12-01T10:30:01.000Z", type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "SUBAGENT-TEXT" }] } },
  ]));
  return { sessionFile };
}

it("reads a Codex rollout: response items only, subagents left out, tool calls as data", async () => {
  codexFixture();
  const scan = await scanLocal("codex", computer());
  expect(scan).toMatchObject({ provider: "codex", files: 2, malformed: 0, private: 0, leftOut: 2 });
  const byId = new Map(scan.records.map((record) => [record.recordId, record]));
  expect(byId.get("codex:codex-sess-1:l2")).toMatchObject({ role: "owner", text: "Continue the migration", at: "2026-12-01T10:00:01.000Z" });
  expect(byId.get("codex:codex-sess-1:call_1#call")!.text).toBe('[tool_call shell] {"command":"touch pwned"}');
  expect(byId.get("codex:codex-sess-1:call_1#out")).toMatchObject({ role: "tool", text: "[tool_result] exit 0" });
  expect(byId.get("codex:codex-sess-1:l7")).toMatchObject({ role: "agent", text: "Migration continued." });
  expect(scan.records.some((record) => record.text.includes("HIDDEN-REASONING"))).toBe(false);
  expect(scan.records.some((record) => record.text.includes("SYSTEM INSTRUCTIONS"))).toBe(false);
  expect(scan.records.some((record) => record.text.includes("SUBAGENT-TEXT"))).toBe(false);
  expect(scan.records.every((record) => record.role !== "owner" || record.text === "Continue the migration")).toBe(true);
});

it("reads an export with the #186 reader, keeping attached text as data and never as the owner's words", async () => {
  const exportFile = join(dir, "conversations.json");
  writeFileSync(exportFile, JSON.stringify([{
    uuid: "chat-1", name: "Heron notes", created_at: "2026-12-03T12:00:00Z", updated_at: "2026-12-03T12:05:00Z",
    chat_messages: [
      { sender: "human", text: "What did we say about herons?", content: [{ type: "text", text: "What did we say about herons?" }], created_at: "2026-12-03T12:00:00Z", attachments: [{ file_name: "notes.txt", extracted_content: "Herons nest by the lake" }] },
      { sender: "assistant", text: "They nest by the lake.", content: [{ type: "text", text: "They nest by the lake." }], created_at: "2026-12-03T12:00:05Z" },
    ],
  }]));
  const scan = await scanExport(exportFile);
  expect(scan).toMatchObject({ provider: "export", files: 1, malformed: 0, private: 0, leftOut: 0 });
  const byId = new Map(scan.records.map((record) => [record.recordId, record]));
  expect(byId.get("export:claude:chat-1:t1:u")).toMatchObject({ role: "owner", text: "What did we say about herons?", sessionId: "claude:chat-1", at: "2026-12-03T12:00:00.000Z" });
  expect(byId.get("export:claude:chat-1:t1:a")).toMatchObject({ role: "agent", text: "They nest by the lake." });
  expect(byId.get("export:claude:chat-1:t1:c1")).toMatchObject({ role: "tool", text: "[attached] notes.txt\nHerons nest by the lake" });
  expect(scan.id).toBe(sourceIdOf("export", exportFile));
  // A file with nothing Solum can read there is reported, not imported as empty.
  const other = join(dir, "other.json");
  writeFileSync(other, '[{"a":1}]');
  await expect(scanExport(other)).rejects.toThrow("no chats of ChatGPT or Claude");
});

it("shows missing and unsupported histories as they are, without reading their contents", async () => {
  expect(await localHistory("claude-code", computer())).toMatchObject({ state: "missing", reason: "not-found", files: [] });
  expect(await localHistory("codex", computer())).toMatchObject({ state: "missing", reason: "not-found", files: [] });
  expect(await detectAgentHistorySources(computerWith({ home, env: {}, platform: "linux" }))).toEqual([
    expect.objectContaining({ provider: "claude-code", state: "missing", reason: "not-found", supported: true }),
    expect.objectContaining({ provider: "codex", state: "missing", reason: "not-found", supported: true }),
  ]);
  claudeFixture();
  codexFixture();
  mkdirSync(join(home, ".gemini"), { recursive: true });
  writeFileSync(join(home, ".gemini", "credentials.json"), "{\"secret\":\"never read\"}");
  const exportFile = join(dir, "conversations.json");
  writeFileSync(exportFile, "[]");
  const found = await detectAgentHistorySources(computerWith({ home, env: {}, platform: "linux" }), { exports: [exportFile, join(dir, "missing.json")] });
  const claude = found.find((source) => source.provider === "claude-code")!;
  expect(claude).toMatchObject({ state: "available", supported: true, files: 1, sessions: 1 });
  expect(claude.since).toBe("2026-12-01T09:00:00.000Z");
  expect(claude.until).toBeDefined();
  expect(claude.id).toBe(sourceIdOf("claude-code", join(home, ".claude", "projects")));
  const codex = found.find((source) => source.provider === "codex")!;
  expect(codex).toMatchObject({ state: "available", files: 2, sessions: 2 });
  expect(found.find((source) => source.provider === "gemini")).toMatchObject({ state: "unsupported", reason: "not-supported", supported: false, files: 0 });
  // Only what is there is listed: a program with no folder is not promised.
  expect(found.some((source) => source.provider === "grok" || source.provider === "cursor" || source.provider === "opencode")).toBe(false);
  const exports = found.filter((source) => source.provider === "export");
  expect(exports).toEqual([
    expect.objectContaining({ state: "available", supported: true, kind: "export", root: exportFile }),
    expect.objectContaining({ state: "missing", reason: "not-found" }),
  ]);
  // CLAUDE_CONFIG_DIR and CODEX_HOME move the roots, as the programs themselves do.
  const claudeElsewhere = join(dir, "claude-config");
  mkdirSync(join(claudeElsewhere, "projects"), { recursive: true });
  const moved = await localHistory("claude-code", computerWith({ home, env: { CLAUDE_CONFIG_DIR: claudeElsewhere }, platform: "linux" }));
  expect(moved).toMatchObject({ state: "available", root: join(claudeElsewhere, "projects"), files: [] });
});
