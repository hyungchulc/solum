import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { Conversations } from "../db/conversations.js";
import { OneDb } from "../db/oneDb.js";
import { EXPORTED, LEFT_TABLES, SETTINGS_TABLE } from "../transfer/exportTables.js";
import { NOT_SYNCED, SYNCED, SyncContents } from "./contents.js";

it("has a decision about every table, and about every column of what is synced", () => {
  // exportAll.test.ts makes sure that these are all tables that Solum has. A new one fails here too: decide in contents.ts whether it is synced.
  expect([...Object.keys(SYNCED), ...NOT_SYNCED].sort()).toEqual([...Object.keys(EXPORTED), ...LEFT_TABLES, SETTINGS_TABLE].sort());
  const workspaceDir = mkdtempSync(join(tmpdir(), "solum-sync-test-")), db = new OneDb({ workspaceDir });
  try {
    void new SyncContents(db);
    for (const [table, { sent, not }] of Object.entries(SYNCED)) {
      const columns = db.sqlite.prepare("SELECT name FROM pragma_table_info(?)").all(table).map(({ name }) => name as string);
      expect([table, columns.sort()]).toEqual([table, `${sent} ${not ?? ""}`.trim().split(" ").sort()]);
    }
  } finally {
    db.close();
    rmSync(workspaceDir, { recursive: true, force: true });
  }
});

it("keeps a private turn and the receipts of local tools on this device, and sends nothing of a chat that has only private turns", () => {
  const workspaceDir = mkdtempSync(join(tmpdir(), "solum-sync-test-")), db = new OneDb({ workspaceDir });
  try {
    const contents = new SyncContents(db), chats = new Conversations(db);
    const chat = chats.add(undefined, { message: "Shared", reply: "Yes", modelUsed: "claude", onDevice: false, context: [], files: [],
      tools: [{ server: "Solum", tool: "save_note", input: { title: "buy milk" }, outcome: "answered", text: "", savedNote: { recordId: "note-1", title: "buy milk", receiptId: "receipt-1" } },
        { server: "Solum", tool: "plan_widget", input: { title: "Bills" }, outcome: "answered", text: "", widgetProposal: { id: "two", wish: "PRIVATE WISH", widget: { version: 1, title: "Bills", size: "small", parts: [{ kind: "clock" }] } } },
        { server: "Solum", tool: "plan_job", input: { title: "Plan" }, outcome: "answered", text: "", jobProposal: { id: "one", job: { name: "Plan", prompt: "PROPOSED PROMPT", modelId: "claude", onDevice: false, schedule: "0 8 * * *", timeZone: "", reads: { records: true, memory: false }, result: { note: true, notice: true } } } }] })!.id;
    chats.add(chat, { message: "PRIVATE TURN", reply: "Private", modelUsed: "solum-local", onDevice: true, context: [], files: [] });
    const doc = contents.read("chat", chat)!;
    expect(doc.turns).toHaveLength(1);
    expect(doc.turns![0]!.message).toBe("Shared");
    expect(JSON.parse(doc.turns![0]!.tools as string)).toEqual([{ server: "Solum", tool: "save_note", input: { title: "buy milk" }, outcome: "answered", text: "" }, { server: "Solum", tool: "plan_widget", input: { title: "Bills" }, outcome: "answered", text: "" }, { server: "Solum", tool: "plan_job", input: { title: "Plan" }, outcome: "answered", text: "" }]);
    expect(JSON.stringify(doc)).not.toContain("PRIVATE");
    const secret = chats.add(undefined, { message: "PRIVATE ONLY", reply: "Private", modelUsed: "solum-local", onDevice: true, context: [], files: [] })!.id;
    expect(contents.read("chat", secret)).toBeUndefined();
  } finally {
    db.close();
    rmSync(workspaceDir, { recursive: true, force: true });
  }
});
