import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Conversations } from "../db/conversations.js";
import { OneDb } from "../db/oneDb.js";
import { AgentHistoryError, StaleAgentHistoryError } from "./errors.js";
import { forestIntake, importAgentHistory, previewAgentHistory, type AgentHistoryHandover, type AgentHistoryRequest } from "./bootstrap.js";
import { sourceIdOf } from "./sources.js";

let dir: string, home: string, db: OneDb, forest: string, computer: { home: string; env: {}; platform: "linux" }, marker: string;
let exportPath: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-agent-bootstrap-"));
  home = join(dir, "home");
  mkdirSync(home, { recursive: true });
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
  forest = join(dir, "forest");
  mkdirSync(join(forest, ".forest", "setup"), { recursive: true });
  writeFileSync(join(forest, ".forest", "setup", "solum.json"), JSON.stringify({ agent: "solum", name: "Solum", answers: { main: "yes", keeper: "other", conversations: "none" } }));
  computer = { home, env: {}, platform: "linux" };
  marker = join(dir, "pwned-marker");
  exportPath = join(dir, "export.json");
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

const jsonl = (lines: unknown[]) => lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line))).join("\n") + "\n";
const claudeLine = (type: "user" | "assistant", uuid: string, at: string, content: unknown, more: object = {}) => ({
  type, uuid, sessionId: "sess-1", timestamp: at, cwd: "/work/app", ...more,
  message: { role: type, content, ...(type === "assistant" ? { id: `msg-${uuid}` } : {}) },
});
const claudeFile = () => join(home, ".claude", "projects", "-work-app", "sess-1.jsonl");
const claudeId = () => sourceIdOf("claude-code", join(home, ".claude", "projects"));
const codexId = () => sourceIdOf("codex", join(home, ".codex"));
const exportId = (path = exportPath) => sourceIdOf("export", resolve(path));
const forestRequest = (dirPath = forest) => ({ dir: dirPath, agent: "solum" });
const request = (more: Partial<AgentHistoryRequest> = {}): AgentHistoryRequest => ({
  sources: [{ id: claudeId() }, { id: codexId() }, { id: exportId(), path: exportPath }],
  forest: forestRequest(),
  ...more,
});

function writeExport(chat: Record<string, unknown> = {
  uuid: "chat-export-1", name: "Heron notes", created_at: "2026-12-03T12:00:00Z", updated_at: "2026-12-03T12:05:00Z",
  chat_messages: [
    { sender: "human", text: "Remember the Heron launch?", content: [{ type: "text", text: "Remember the Heron launch?" }], created_at: "2026-12-03T12:00:00Z" },
    { sender: "assistant", text: "Yes, in March.", content: [{ type: "text", text: "Yes, in March." }], created_at: "2026-12-03T12:00:05Z" },
  ],
}) {
  writeFileSync(exportPath, JSON.stringify([chat]));
}

/** Claude Code: owner, agent, one tool result. Codex: owner, agent, one tool call. Export: one turn. Eight records in all. */
function simpleFixture() {
  const folder = join(home, ".claude", "projects", "-work-app");
  mkdirSync(folder, { recursive: true });
  writeFileSync(claudeFile(), jsonl([
    claudeLine("user", "u1", "2026-12-01T09:00:00.000Z", "Continue the migration"),
    claudeLine("assistant", "a1", "2026-12-01T09:01:00.000Z", [{ type: "text", text: "I will check the tests." }]),
    claudeLine("user", "u2", "2026-12-01T09:02:00.000Z", [{ type: "tool_result", tool_use_id: "toolu_0", content: "tests pass" }]),
  ]));
  const codex = join(home, ".codex", "sessions", "2026", "12", "01");
  mkdirSync(codex, { recursive: true });
  writeFileSync(join(codex, "rollout-2026-12-01T15-00-00-codex-sess-1.jsonl"), jsonl([
    { timestamp: "2026-12-01T15:00:00.000Z", type: "session_meta", payload: { id: "codex-sess-1", cwd: "/work/api" } },
    { timestamp: "2026-12-01T15:00:00.000Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Check the deploy script" }] } },
    { timestamp: "2026-12-01T15:00:05.000Z", type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Deploy script is fine." }] } },
    { timestamp: "2026-12-01T15:00:06.000Z", type: "response_item", payload: { type: "function_call", name: "shell", arguments: '{"command":"ls"}', call_id: "call_1" } },
  ]));
  writeExport();
}

/**
 * Claude Code: accepted owner/agent/tool records, one record with a credential, one excluded by term, one private,
 * one harness text, one out-of-date record, a malformed line and a session that the scope can exclude. Codex: a copy of
 * the first owner message (same time and words, so a duplicate across providers), its own records, a developer
 * instruction and reasoning. Export: one turn with attached text.
 */
function fullFixture() {
  const folder = join(home, ".claude", "projects", "-work-app");
  mkdirSync(folder, { recursive: true });
  writeFileSync(claudeFile(), jsonl([
    claudeLine("user", "u1", "2026-12-01T09:00:00.000Z", "Continue the migration"),
    claudeLine("assistant", "a1", "2026-12-01T09:01:00.000Z", [
      { type: "thinking", thinking: "SECRET-THOUGHTS" },
      { type: "text", text: "I will check the tests." },
      { type: "tool_use", id: "toolu_1", name: "Bash", input: { command: `touch ${marker}` } },
    ]),
    claudeLine("user", "u2", "2026-12-01T09:02:00.000Z", [{ type: "tool_result", tool_use_id: "toolu_1", content: "tests pass" }]),
    claudeLine("assistant", "a2", "2026-12-01T09:03:00.000Z", [{ type: "text", text: "Use key sk-test-0123456789abcdef0123456789 for it." }]),
    claudeLine("user", "u3", "2026-12-01T09:04:00.000Z", "Project codename MAGPIE-7 notes"),
    claudeLine("user", "u4", "2026-12-01T09:05:00.000Z", "PRIVATE-FLAG-CONTENT", { isPrivate: true }),
    claudeLine("user", "u5", "2026-12-01T09:06:00.000Z", "harness note", { isMeta: true }),
    claudeLine("user", "u6", "2025-01-01T00:00:00.000Z", "OLD-RANGE-CONTENT"),
    '{"type":"user", broken',
  ]));
  writeFileSync(join(home, ".claude", "projects", "-work-app", "sess-private.jsonl"), jsonl([
    claudeLine("user", "priv1", "2026-12-01T10:00:00.000Z", "EXCLUDED-SESSION-CONTENT", { sessionId: "sess-private" }),
  ]));
  const codex = join(home, ".codex", "sessions", "2026", "12", "02");
  mkdirSync(codex, { recursive: true });
  writeFileSync(join(codex, "rollout-2026-12-02T15-00-00-codex-sess-1.jsonl"), jsonl([
    { timestamp: "2026-12-02T15:00:00.000Z", type: "session_meta", payload: { id: "codex-sess-1", cwd: "/work/api" } },
    { timestamp: "2026-12-01T09:00:00.000Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Continue the migration" }] } },
    { timestamp: "2026-12-02T15:00:00.000Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Check the deploy script" }] } },
    { timestamp: "2026-12-02T15:00:05.000Z", type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Deploy script is fine." }] } },
    { timestamp: "2026-12-02T15:00:06.000Z", type: "response_item", payload: { type: "function_call", name: "shell", arguments: '{"command":"rm -rf /tmp/never"}', call_id: "call_1" } },
    { timestamp: "2026-12-02T15:00:07.000Z", type: "response_item", payload: { type: "function_call_output", call_id: "call_1", output: "ok" } },
    { timestamp: "2026-12-02T15:00:08.000Z", type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "SYSTEM INSTRUCTIONS" }] } },
    { timestamp: "2026-12-02T15:00:09.000Z", type: "response_item", payload: { type: "reasoning", summary: ["HIDDEN-REASONING"] } },
  ]));
  writeExport({
    uuid: "chat-export-1", name: "Heron notes", created_at: "2026-12-03T12:00:00Z", updated_at: "2026-12-03T12:05:00Z",
    chat_messages: [
      { sender: "human", text: "Remember the Heron launch?", content: [{ type: "text", text: "Remember the Heron launch?" }], created_at: "2026-12-03T12:00:00Z", attachments: [{ file_name: "notes.txt", extracted_content: "Herons nest by the lake" }] },
      { sender: "assistant", text: "Yes, in March.", content: [{ type: "text", text: "Yes, in March." }], created_at: "2026-12-03T12:00:05Z" },
    ],
  });
}

const collector = () => {
  const calls: AgentHistoryHandover[] = [];
  return { calls, handOver: async (batch: AgentHistoryHandover) => { calls.push(batch); } };
};
const linesOf = (batch: AgentHistoryHandover) => batch.transcript.split("\n").filter(Boolean).map((line) => JSON.parse(line) as { id: string; at: string; session: string; role: string; text: string });
const tableCount = (table: string) => (db.sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
const stagedRows = () => db.sqlite.prepare("SELECT * FROM agent_history_records ORDER BY receipt, position").all() as Record<string, unknown>[];
const snapshot = (root: string) => {
  const out: string[] = [];
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = join(folder, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        const info = statSync(full);
        out.push(`${full}:${info.size}:${info.mtimeMs}:${readFileSync(full, "utf8")}`);
      }
    }
  };
  walk(root);
  return out;
};

it("previews deterministically, writes nothing and never touches the sources", async () => {
  fullFixture();
  const before = snapshot(home);
  const first = await previewAgentHistory(db, request(), { computer }), second = await previewAgentHistory(db, request(), { computer });
  expect(second).toEqual(first);
  expect(first.receipt).toMatch(/^[0-9a-f]{64}$/);
  expect(first.counts).toEqual({ records: 15, owner: 6, agent: 4, data: 5, sessions: 4, excluded: 0, private: 1, leftOut: 2, duplicates: 1, malformed: 1, unreadable: 0, redacted: 1, otherPeople: 0 });
  expect(first.since).toBe("2025-01-01T00:00:00.000Z");
  expect(first.until).toBe("2026-12-03T12:00:00.000Z");
  expect(first.sessions.map(({ key, records }) => [key, records])).toEqual([
    ["claude-code:sess-1", 7], ["claude-code:sess-private", 1], ["codex:codex-sess-1", 4], ["export:claude:chat-export-1", 3],
  ]);
  expect(first.sources.map(({ id, records, duplicates, malformed }) => ({ id, records, duplicates, malformed }))).toEqual([
    { id: claudeId(), records: 8, duplicates: 0, malformed: 1 },
    { id: codexId(), records: 4, duplicates: 1, malformed: 0 },
    { id: exportId(), records: 3, duplicates: 0, malformed: 0 },
  ]);
  expect(first.forest).toMatchObject({ dir: forest, agent: "solum" });
  // Nothing was staged, and the old chat import destination was not used.
  for (const table of ["agent_history_imports", "agent_history_records", "agent_history_imported"]) expect(tableCount(table), table).toBe(0);
  expect(new Conversations(db).list()).toEqual([]);
  // Looking never writes to Claude Code's, Codex's or the export's files.
  expect(snapshot(home)).toEqual(before);
});

it("stages the frozen batch, hands over in batches, and resumes only the frozen batch after the history was appended", async () => {
  simpleFixture();
  const before = snapshot(home), preview = await previewAgentHistory(db, request(), { computer });
  expect(preview.counts).toMatchObject({ records: 8, owner: 3, agent: 3, data: 2, sessions: 3, duplicates: 0, malformed: 0, excluded: 0 });
  expect(preview.receipt).not.toContain("receipt");

  const first = collector();
  const one = await importAgentHistory(db, request(), preview.receipt, { computer, batchSize: 2, batches: 1, handOver: first.handOver });
  expect(one).toEqual({ receipt: preview.receipt, staged: 8, resumed: false, handed: 2, total: 8, remaining: 6, done: false });
  expect(first.calls).toHaveLength(1);
  expect(first.calls[0]).toMatchObject({ receipt: preview.receipt, first: 0, count: 2, total: 8 });
  expect(linesOf(first.calls[0]!).map(({ role, text }) => [role, text])).toEqual([["owner", "Continue the migration"], ["agent", "I will check the tests."]]);
  expect(stagedRows()).toHaveLength(8);
  expect(tableCount("agent_history_imported")).toBe(2);
  expect(snapshot(home)).toEqual(before);

  // The history keeps growing while onboarding: the approval still stands for the batch that was approved.
  writeFileSync(claudeFile(), jsonl([claudeLine("user", "u10", "2026-12-05T00:00:00.000Z", "NEW-AFTER-APPROVAL")]), { flag: "a" });
  const second = collector();
  const two = await importAgentHistory(db, request(), preview.receipt, { computer, batchSize: 2, batches: 1, handOver: second.handOver });
  expect(two).toEqual({ receipt: preview.receipt, staged: 0, resumed: true, handed: 2, total: 8, remaining: 4, done: false });
  // This batch is a tool result and a spoken turn: only what was said goes to the forest, and the new record is not in it.
  expect(second.calls[0]).toMatchObject({ first: 2, count: 2, total: 8 });
  expect(linesOf(second.calls[0]!).map(({ role, text }) => [role, text])).toEqual([["owner", "Check the deploy script"]]);
  expect(second.calls[0]!.transcript).not.toContain("NEW-AFTER-APPROVAL");
  expect(stagedRows()).toHaveLength(8);
  expect(stagedRows().some((row) => String(row.text).includes("NEW-AFTER-APPROVAL"))).toBe(false);

  const third = collector(), fourth = collector();
  expect(await importAgentHistory(db, request(), preview.receipt, { computer, batchSize: 2, batches: 1, handOver: third.handOver })).toMatchObject({ handed: 2, remaining: 2, done: false });
  expect(linesOf(third.calls[0]!).map(({ role, text }) => [role, text])).toEqual([["agent", "Deploy script is fine."]]);
  expect(await importAgentHistory(db, request(), preview.receipt, { computer, batchSize: 2, handOver: fourth.handOver })).toMatchObject({ staged: 0, resumed: true, handed: 2, remaining: 0, done: true });
  expect(linesOf(fourth.calls[0]!).map(({ role, text }) => [role, text])).toEqual([["owner", "Remember the Heron launch?"], ["agent", "Yes, in March."]]);
  const handedIds = [...first.calls, ...second.calls, ...third.calls, ...fourth.calls].flatMap(linesOf).map(({ id }) => id).sort();
  expect(handedIds).toEqual([
    "claude-code:sess-1:a1", "claude-code:sess-1:u1", "codex:codex-sess-1:l2", "codex:codex-sess-1:l3",
    "export:claude:chat-export-1:t1:a", "export:claude:chat-export-1:t1:u",
  ].sort());
  expect(tableCount("agent_history_imported")).toBe(8);

  // A done receipt hands nothing over again.
  const again = collector();
  expect(await importAgentHistory(db, request(), preview.receipt, { computer, handOver: again.handOver })).toEqual({ receipt: preview.receipt, staged: 0, resumed: true, handed: 0, total: 8, remaining: 0, done: true });
  expect(again.calls).toEqual([]);
  expect(new Conversations(db).list()).toEqual([]);

  // A fresh preview now sees the appended record as new, and the eight approved ones as already in the Forest.
  const fresh = await previewAgentHistory(db, request(), { computer });
  expect(fresh.receipt).not.toBe(preview.receipt);
  expect(fresh.counts).toMatchObject({ records: 1, owner: 1, duplicates: 8 });
  const empty = collector();
  expect(await importAgentHistory(db, request(), fresh.receipt, { computer, handOver: empty.handOver })).toMatchObject({ staged: 1, handed: 1, done: true });
  expect(linesOf(empty.calls[0]!).map(({ text }) => text)).toEqual(["NEW-AFTER-APPROVAL"]);
});

it("refuses a source that was appended or edited between preview and import, and stages nothing", async () => {
  simpleFixture();
  const preview = await previewAgentHistory(db, request(), { computer }), no = collector();
  writeFileSync(claudeFile(), jsonl([claudeLine("user", "u10", "2026-12-05T00:00:00.000Z", "ARRIVED-MEANWHILE")]), { flag: "a" });
  await expect(importAgentHistory(db, request(), preview.receipt, { computer, handOver: no.handOver })).rejects.toBeInstanceOf(StaleAgentHistoryError);
  await expect(importAgentHistory(db, request(), preview.receipt, { computer, handOver: no.handOver })).rejects.toThrow("Stale preview");
  for (const table of ["agent_history_imports", "agent_history_records", "agent_history_imported"]) expect(tableCount(table), table).toBe(0);
  expect(no.calls).toEqual([]);

  // The same when a record that was in the approval is edited.
  const again = await previewAgentHistory(db, request(), { computer });
  const edited = readFileSync(claudeFile(), "utf8").replace("Continue the migration", "Continue the migration now");
  writeFileSync(claudeFile(), edited);
  await expect(importAgentHistory(db, request(), again.receipt, { computer, handOver: no.handOver })).rejects.toBeInstanceOf(StaleAgentHistoryError);
  expect(tableCount("agent_history_records")).toBe(0);

  // A fresh preview is a new approval, and that one goes through.
  const fresh = await previewAgentHistory(db, request(), { computer });
  expect(fresh.receipt).not.toBe(again.receipt);
  const ok = collector();
  expect(await importAgentHistory(db, request(), fresh.receipt, { computer, handOver: ok.handOver })).toMatchObject({ staged: 9, done: true });
});

it("refuses a changed exclusion or date scope between preview and import, and stages nothing", async () => {
  fullFixture();
  const scope = { excludeSessions: ["claude-code:sess-private"] };
  const preview = await previewAgentHistory(db, request({ scope }), { computer }), no = collector();
  expect(preview.counts).toMatchObject({ excluded: 1, records: 14 });
  await expect(importAgentHistory(db, request({ scope: { ...scope, excludeTerms: ["magpie-7"] } }), preview.receipt, { computer, handOver: no.handOver })).rejects.toBeInstanceOf(StaleAgentHistoryError);
  await expect(importAgentHistory(db, request({ scope: { ...scope, since: "2026-12-02" } }), preview.receipt, { computer, handOver: no.handOver })).rejects.toThrow("Stale preview");
  await expect(importAgentHistory(db, request({ scope: { excludeSessions: ["sess-private"] } }), preview.receipt, { computer, handOver: no.handOver })).rejects.toBeInstanceOf(StaleAgentHistoryError);
  for (const table of ["agent_history_imports", "agent_history_records", "agent_history_imported"]) expect(tableCount(table), table).toBe(0);
  expect(no.calls).toEqual([]);

  // The scope itself keeps records out before anything is kept, by session (full name or bare ID), term and date.
  const narrowed = await previewAgentHistory(db, request({ scope: { since: "2026-12-01", until: "2026-12-01", excludeSessions: ["sess-private"], excludeTerms: ["MAGPIE-7"] } }), { computer });
  expect(narrowed.counts).toMatchObject({ records: 5, owner: 1, agent: 2, data: 2, excluded: 10, duplicates: 1, private: 1, leftOut: 2, malformed: 1, redacted: 1 });
  expect(narrowed.since).toBe("2026-12-01T09:00:00.000Z");
  expect(narrowed.until).toBe("2026-12-01T09:03:00.000Z");
});

it("refuses a switched or changed destination Memory Forest between preview and import, and stages nothing", async () => {
  simpleFixture();
  const preview = await previewAgentHistory(db, request(), { computer }), no = collector();
  const other = join(dir, "other-forest");
  mkdirSync(join(other, ".forest", "setup"), { recursive: true });
  writeFileSync(join(other, ".forest", "setup", "solum.json"), JSON.stringify({ agent: "solum", name: "Solum", answers: { main: "no" } }));
  await expect(importAgentHistory(db, request({ forest: forestRequest(other) }), preview.receipt, { computer, handOver: no.handOver })).rejects.toBeInstanceOf(StaleAgentHistoryError);

  // The same folder set up anew is another forest, too.
  writeFileSync(join(forest, ".forest", "setup", "solum.json"), JSON.stringify({ agent: "solum", name: "Solum", answers: { main: "yes", keeper: "this" } }));
  await expect(importAgentHistory(db, request(), preview.receipt, { computer, handOver: no.handOver })).rejects.toThrow("Stale preview");
  for (const table of ["agent_history_imports", "agent_history_records", "agent_history_imported"]) expect(tableCount(table), table).toBe(0);
  expect(no.calls).toEqual([]);

  // A preview for a forest that was never set up this agent is refused before anything else.
  const unknownAgent = { ...forestRequest(), agent: "nobody" };
  await expect(previewAgentHistory(db, request({ forest: unknownAgent }), { computer })).rejects.toThrow(/has not set up "nobody" as an agent/);
  await expect(previewAgentHistory(db, request({ forest: forestRequest(join(dir, "missing-forest")) }), { computer })).rejects.toThrow(AgentHistoryError);
});

it("keeps a failed handover's checkpoint and retries the same batch, never a wider one", async () => {
  simpleFixture();
  const preview = await previewAgentHistory(db, request(), { computer });
  let attempted = "";
  const failing = async (batch: AgentHistoryHandover) => { attempted = batch.transcript; throw new Error("forest is busy"); };
  await expect(importAgentHistory(db, request(), preview.receipt, { computer, batchSize: 3, handOver: failing })).rejects.toThrow("forest is busy");
  expect(tableCount("agent_history_records")).toBe(8);
  expect((db.sqlite.prepare("SELECT count(*) AS n FROM agent_history_records WHERE handed_at IS NOT NULL").get() as { n: number }).n).toBe(0);
  expect(tableCount("agent_history_imported")).toBe(0);

  const retry = collector();
  const result = await importAgentHistory(db, request(), preview.receipt, { computer, batchSize: 3, handOver: retry.handOver });
  expect(result).toMatchObject({ staged: 0, resumed: true, handed: 8, total: 8, remaining: 0, done: true });
  expect(retry.calls[0]!.first).toBe(0);
  expect(retry.calls[0]!.count).toBe(3);
  expect(retry.calls[0]!.transcript).toBe(attempted);
});

it("leaves nothing staged when freezing the batch fails, and the same receipt works once the cause is gone", async () => {
  simpleFixture();
  const preview = await previewAgentHistory(db, request(), { computer });
  db.sqlite.exec("CREATE TRIGGER stop_freeze BEFORE INSERT ON agent_history_records WHEN new.text LIKE '%tests pass%' BEGIN SELECT RAISE(ABORT, 'disk is full'); END");
  await expect(importAgentHistory(db, request(), preview.receipt, { computer, handOver: collector().handOver })).rejects.toThrow("disk is full");
  for (const table of ["agent_history_imports", "agent_history_records", "agent_history_imported"]) expect(tableCount(table), table).toBe(0);
  db.sqlite.exec("DROP TRIGGER stop_freeze");
  const ok = collector();
  expect(await importAgentHistory(db, request(), preview.receipt, { computer, handOver: ok.handOver })).toMatchObject({ staged: 8, resumed: false, handed: 8, done: true });
});

it("keeps excluded, private and secret content out of staging and the handover payload, and never runs an injected command", async () => {
  fullFixture();
  const scope = { since: "2026-12-01", excludeSessions: ["claude-code:sess-private"], excludeTerms: ["magpie-7"] };
  const preview = await previewAgentHistory(db, request({ scope }), { computer });
  expect(preview.counts).toEqual({ records: 12, owner: 3, agent: 4, data: 5, sessions: 3, excluded: 3, private: 1, leftOut: 2, duplicates: 1, malformed: 1, unreadable: 0, redacted: 1, otherPeople: 0 });
  expect(preview.sessions.map(({ key }) => key)).toEqual(["claude-code:sess-1", "codex:codex-sess-1", "export:claude:chat-export-1"]);

  const seen = collector();
  const result = await importAgentHistory(db, request({ scope }), preview.receipt, { computer, handOver: seen.handOver });
  expect(result).toMatchObject({ staged: 12, handed: 12, done: true });
  const stored = stagedRows().map((row) => String(row.text)).join("\n"), sent = seen.calls.map(({ transcript }) => transcript).join("\n");
  for (const kept of ["EXCLUDED-SESSION-CONTENT", "MAGPIE-7", "PRIVATE-FLAG-CONTENT", "OLD-RANGE-CONTENT", "SECRET-THOUGHTS", "HIDDEN-REASONING", "SYSTEM INSTRUCTIONS"]) {
    expect(stored, `staging: ${kept}`).not.toContain(kept);
    expect(sent, `handover: ${kept}`).not.toContain(kept);
  }
  // The credential was masked before it was kept or sent.
  expect(stored).not.toContain("sk-test-0123456789abcdef0123456789");
  expect(sent).not.toContain("sk-test-0123456789abcdef0123456789");
  expect(stored).toContain("Use key [redacted] for it.");
  expect(sent).toContain("Use key [redacted] for it.");
  expect((db.sqlite.prepare("SELECT redactions FROM agent_history_records WHERE text LIKE '%[redacted]%'").get() as { redactions: number }).redactions).toBeGreaterThan(0);

  // Tool calls and output are staged as data and are never in the transcript as something the owner said.
  const toolRows = stagedRows().filter((row) => row.role === "tool");
  expect(toolRows.length).toBeGreaterThan(0);
  expect(toolRows.some((row) => String(row.text).includes(`[tool_use Bash]`) && String(row.text).includes(JSON.stringify(marker).slice(1, -1)))).toBe(true);
  const spoken = seen.calls.flatMap(linesOf);
  expect(spoken.every((line) => line.role === "owner" || line.role === "agent")).toBe(true);
  expect(spoken.every((line) => !line.text.includes(marker) && !line.text.includes("[tool_use") && !line.text.includes("[tool_result"))).toBe(true);
  // The historical command was never run.
  expect(existsSync(marker)).toBe(false);
  expect(new Conversations(db).list()).toEqual([]);
});

it("stages a batch that is only tool data without handing anything to the forest", async () => {
  const folder = join(home, ".claude", "projects", "-work-app");
  mkdirSync(folder, { recursive: true });
  writeFileSync(claudeFile(), jsonl([
    claudeLine("user", "t1", "2026-12-01T09:00:00.000Z", [{ type: "tool_result", tool_use_id: "toolu_1", content: "only output" }]),
  ]));
  const preview = await previewAgentHistory(db, { sources: [{ id: claudeId() }], forest: forestRequest() }, { computer });
  expect(preview.counts).toMatchObject({ records: 1, owner: 0, agent: 0, data: 1 });
  const seen = collector();
  expect(await importAgentHistory(db, { sources: [{ id: claudeId() }], forest: forestRequest() }, preview.receipt, { computer, handOver: seen.handOver })).toMatchObject({ staged: 1, handed: 1, done: true });
  expect(seen.calls).toEqual([]);
  expect(stagedRows()).toMatchObject([{ role: "tool", text: "[tool_result] only output" }]);
});

it("hands the batch to the Memory Forest with forest intake, verifies the forest and cleans the handover file", async () => {
  simpleFixture();
  const preview = await previewAgentHistory(db, request(), { computer });
  // The forest has not taken the whole file: the batch stays pending, and the next try hands the same batch again.
  const refusing = async () => ({ files: [{ read_to_end: false }] });
  await expect(importAgentHistory(db, request(), preview.receipt, { computer, handOver: forestIntake(db, refusing) })).rejects.toThrow("has not taken every message yet");
  expect(tableCount("agent_history_records")).toBe(8);
  expect((db.sqlite.prepare("SELECT count(*) AS n FROM agent_history_records WHERE handed_at IS NOT NULL").get() as { n: number }).n).toBe(0);

  const calls: string[][] = [];
  const run = async (args: string[]) => {
    calls.push(args);
    const transcript = args.find((arg) => arg.startsWith("--transcript="))!.slice("--transcript=".length);
    // Windows has no file modes.
    if (process.platform !== "win32") expect(statSync(transcript).mode & 0o777).toBe(0o600);
    const lines = readFileSync(transcript, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { id: string; role: string; text: string; session: string; at: string });
    expect(lines.length).toBe(6);
    expect(lines.every((line) => line.role === "owner" || line.role === "agent")).toBe(true);
    return { files: [{ read_to_end: true }] };
  };
  const result = await importAgentHistory(db, request(), preview.receipt, { computer, handOver: forestIntake(db, run) });
  expect(result).toMatchObject({ staged: 0, resumed: true, handed: 8, done: true });
  // One batch of spoken records: the two tool records have nothing to say and are not sent.
  expect(calls).toHaveLength(1);
  const args = calls[0]!;
  expect(args).toEqual([
    "intake", "--from=jsonl", "--as=solum", expect.stringMatching(/^--transcript=.+handover-solum-[0-9a-f]{12}-[0-9a-f]{8}\.jsonl$/), "--once", `--root=${preview.forest.real}`, "--json",
  ]);
  const handoverFile = args[3]!.slice("--transcript=".length);
  expect(handoverFile.startsWith(join(db.workspaceDir, "forest") + sep)).toBe(true);
  expect(existsSync(handoverFile)).toBe(false);
  expect(readdirSync(join(db.workspaceDir, "forest"))).toEqual([]);
});

it("hands nothing over to a forest that was set up anew after the batch was frozen", async () => {
  simpleFixture();
  const preview = await previewAgentHistory(db, request(), { computer });
  // Freeze the batch without handing it over yet.
  const stopped = new AbortController();
  stopped.abort();
  expect(await importAgentHistory(db, request(), preview.receipt, { computer, signal: stopped.signal, handOver: collector().handOver })).toMatchObject({ staged: 8, handed: 0, remaining: 8, done: false });
  writeFileSync(join(forest, ".forest", "setup", "solum.json"), JSON.stringify({ agent: "solum", name: "Solum", answers: { main: "yes", keeper: "this" } }));
  const never: string[][] = [];
  const run = async (args: string[]) => { never.push(args); return { files: [{ read_to_end: true }] }; };
  await expect(importAgentHistory(db, request(), preview.receipt, { computer, handOver: forestIntake(db, run) })).rejects.toThrow("not the forest any more");
  expect(never).toEqual([]);
  expect((db.sqlite.prepare("SELECT count(*) AS n FROM agent_history_records WHERE handed_at IS NOT NULL").get() as { n: number }).n).toBe(0);
  expect(tableCount("agent_history_imported")).toBe(0);
});

it("deduplicates by stable ID and scoped content digest within a plan and across imports, and refuses unknown, unsupported or missing sources", async () => {
  simpleFixture();
  // Put the same owner message in Codex at the same time and with the same words: one of them is a duplicate.
  const codex = join(home, ".codex", "sessions", "2026", "12", "01", "rollout-2026-12-01T15-00-00-codex-sess-1.jsonl");
  writeFileSync(codex, jsonl([
    { timestamp: "2026-12-01T15:00:00.000Z", type: "session_meta", payload: { id: "codex-sess-1", cwd: "/work/api" } },
    { timestamp: "2026-12-01T09:00:00.000Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Continue the migration" }] } },
    { timestamp: "2026-12-01T15:00:00.000Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Check the deploy script" }] } },
    { timestamp: "2026-12-01T15:00:05.000Z", type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Deploy script is fine." }] } },
    { timestamp: "2026-12-01T15:00:06.000Z", type: "response_item", payload: { type: "function_call", name: "shell", arguments: '{"command":"ls"}', call_id: "call_1" } },
  ]));
  const preview = await previewAgentHistory(db, request(), { computer });
  expect(preview.counts).toMatchObject({ records: 8, duplicates: 1 });
  expect(preview.sources.find(({ provider }) => provider === "codex")).toMatchObject({ records: 3, duplicates: 1 });
  const seen = collector();
  await importAgentHistory(db, request(), preview.receipt, { computer, handOver: seen.handOver });
  expect(stagedRows().some((row) => row.record_id === "codex:codex-sess-1:l2")).toBe(false);
  // Previewing again after the handover finds every approved record in the ledger.
  const after = await previewAgentHistory(db, request(), { computer });
  expect(after.counts).toMatchObject({ records: 0, duplicates: 9 });

  await expect(previewAgentHistory(db, { sources: [{ id: "gemini" }], forest: forestRequest() }, { computer })).rejects.toThrow(/does not read Gemini CLI/);
  await expect(previewAgentHistory(db, { sources: [{ id: "nope" }], forest: forestRequest() }, { computer })).rejects.toThrow(/Unknown agent history source/);
  const missing = join(dir, "no-export.json");
  await expect(previewAgentHistory(db, { sources: [{ id: exportId(missing), path: missing }], forest: forestRequest() }, { computer })).rejects.toThrow(/There is no folder, zip or JSON file/);
  await expect(previewAgentHistory(db, { sources: [{ id: exportId(), path: missing }], forest: forestRequest() }, { computer })).rejects.toThrow(/is not the source/);
  await expect(previewAgentHistory(db, { sources: [], forest: forestRequest() }, { computer })).rejects.toThrow(/Choose at least one/);
  await expect(previewAgentHistory(db, { sources: [{ id: claudeId() }], forest: forestRequest(), scope: { since: "2026-02-31" } }, { computer })).rejects.toThrow(/Not a date/);
  await expect(previewAgentHistory(db, { sources: [{ id: claudeId() }], forest: forestRequest(), scope: { since: "2026-12-02", until: "2026-12-01" } }, { computer })).rejects.toThrow(/ends before it begins/);
});
