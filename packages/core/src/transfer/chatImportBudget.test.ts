import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { Conversations } from "../db/conversations.js";
import { importChats, previewChats } from "./chats.js";
import { TRANSFER_LIMITS, TransferError, writeZip } from "./zip.js";

const normal = { ...TRANSFER_LIMITS };
let root: string, db: OneDb, chats: Conversations;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "solum-chat-budget-"));
  db = new OneDb({ workspaceDir: join(root, "workspace") });
  chats = new Conversations(db);
});
afterEach(() => {
  Object.assign(TRANSFER_LIMITS, normal);
  db.close();
  rmSync(root, { recursive: true, force: true });
});
const chat = (id: string, fill = "") => Buffer.from(JSON.stringify([{
  uuid: id, name: `Synthetic ${id}`, created_at: "2026-01-02T03:04:05Z", updated_at: "2026-01-02T03:04:06Z",
  chat_messages: [{ sender: "human", text: `Hello ${fill}`, created_at: "2026-01-02T03:04:05Z" }, { sender: "assistant", text: "Hi", created_at: "2026-01-02T03:04:06Z" }],
}]));
const chosen = (path: string, bytes: Uint8Array) => ({ path, contentBase64: Buffer.from(bytes).toString("base64") });
const zip = (name: string, files: Uint8Array[]) => chosen(name, writeZip(files.map((bytes, i) => ({ path: `conversations-${i}.json`, bytes }))));

// Both the preview and write path must reject over-limit data, even with a previously valid receipt.
async function refused(source: Parameters<typeof previewChats>[1], limits: Partial<typeof TRANSFER_LIMITS>) {
  const receipt = (await previewChats(db, source)).receipt;
  expect(chats.list()).toEqual([]);
  Object.assign(TRANSFER_LIMITS, limits);
  for (const run of [() => previewChats(db, source), () => importChats(db, source, receipt)]) {
    const error = await run().catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(TransferError);
    expect((error as Error).message).toContain("more than Solum takes at once");
    expect(chats.list()).toEqual([]);
  }
}

describe("chat import aggregate limits", () => {
  it("caps decoded bytes and selected file count across separate JSON files", async () => {
    const one = chat("a"), two = chat("b"), source = { files: [chosen("a.json", one), chosen("b.json", two)] };
    await refused(source, { bytes: one.length + two.length - 1 });
    Object.assign(TRANSFER_LIMITS, normal);
    await refused(source, { files: 1 });
  });
  it("shares the uncompressed byte and entry budgets across individually valid zip files", async () => {
    const one = chat("a", "a".repeat(1200)), two = chat("b", "b".repeat(1200));
    const source = { files: [zip("a.zip", [one]), zip("b.zip", [two])] };
    expect(source.files.reduce((size, f) => size + Buffer.from(f.contentBase64, "base64").length, 0)).toBeLessThan(one.length + two.length - 1);
    await refused(source, { bytes: one.length + two.length - 1 });
    Object.assign(TRANSFER_LIMITS, normal);
    const many = { files: [zip("a.zip", [chat("a"), chat("b")]), zip("b.zip", [chat("c")])] };
    await refused(many, { files: 2 });
  });
  it("shares the budget across direct JSON and zip in both input orders", async () => {
    const one = chat("a", "a".repeat(1200)), two = chat("b", "b".repeat(1200));
    const files = [chosen("a.json", one), zip("b.zip", [two])];
    for (const order of [files, [...files].reverse()]) {
      Object.assign(TRANSFER_LIMITS, normal);
      await refused({ files: order }, { bytes: one.length + two.length - 1 });
    }
  });
  it("caps actual selected decoded input bytes even when an input is not read as a chat", async () => {
    const file = chat("a"), ignored = Buffer.alloc(200, 17);
    const source = { files: [chosen("a.json", file), chosen("ignored.bin", ignored)] };
    await refused(source, { bytes: file.length + ignored.length - 1 });
  });
  it("allows padded, unpadded and whitespace-wrapped JSON at the exact decoded-byte boundary", async () => {
    const a = chat("a"), b = chat("b");
    const files = [chosen("a.json", a), chosen("b.json", b)];
    files[1]!.contentBase64 = files[1]!.contentBase64.replace(/=+$/, "").split("").join(" ");
    Object.assign(TRANSFER_LIMITS, { files: 2, bytes: a.length + b.length });
    const preview = await previewChats(db, { files });
    expect(preview.counts.create).toBe(2);
    expect(await importChats(db, { files }, preview.receipt)).toEqual({ created: 2, grown: 0 });
  });
  it("allows chosen archives at the exact uncompressed aggregate boundary", async () => {
    const a = chat("a", "x".repeat(1200)), b = chat("b", "y".repeat(1200));
    const files = [zip("a.zip", [a]), zip("b.zip", [b])];
    Object.assign(TRANSFER_LIMITS, { files: 2, bytes: a.length + b.length });
    const preview = await previewChats(db, { files });
    expect(preview.counts.create).toBe(2);
    expect(await importChats(db, { files }, preview.receipt)).toEqual({ created: 2, grown: 0 });
    expect(chats.list()).toHaveLength(2);
  });
  it("caps selected JSON files read from a folder and retains exact-boundary imports", async () => {
    const folder = join(root, "export"); mkdirSync(folder);
    const a = chat("a"), b = chat("b");
    writeFileSync(join(folder, "conversations-1.json"), a); writeFileSync(join(folder, "conversations-2.json"), b);
    const source = { path: folder };
    await refused(source, { files: 1 });
    Object.assign(TRANSFER_LIMITS, normal);
    await refused(source, { bytes: a.length + b.length - 1 });
    Object.assign(TRANSFER_LIMITS, { files: 2, bytes: a.length + b.length });
    const preview = await previewChats(db, source);
    expect(preview.counts.create).toBe(2);
    expect(await importChats(db, source, preview.receipt)).toEqual({ created: 2, grown: 0 });
    expect(chats.list()).toHaveLength(2);
  });
});
