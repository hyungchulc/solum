import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Conversations, type NewTurn } from "./conversations.js";
import { OneDb } from "./oneDb.js";

let workspaceDir: string;
let db: OneDb;
let chats: Conversations;
let minute = 0;

beforeEach(async () => {
  workspaceDir = await mkdtemp(join(tmpdir(), "solum-chats-"));
  db = new OneDb({ workspaceDir });
  chats = new Conversations(db, () => new Date(Date.UTC(2026, 0, 1, 0, minute++)));
});

afterEach(async () => {
  db.close();
  await rm(workspaceDir, { recursive: true, force: true });
});

const turn = (message: string, extra: Partial<NewTurn> = {}): NewTurn =>
  ({ message, reply: `Re: ${message}`, modelUsed: "claude", onDevice: false, context: [], files: [], ...extra });

describe("Conversations", () => {
  it("knows what was attached to the last messages, and keeps what stays here from everybody else", () => {
    const file = (name: string) => ({ id: name, name, mimeType: "image/png", kind: "image" as const, sizeBytes: 1, relativePath: name, uploadedAt: "" });
    let id: string | undefined;
    for (const [message, extra] of [["A", { files: [file("a")] }], ["B", { files: [file("b"), file("c")], onDevice: true }], ["C", {}], ["D", { files: [file("d")] }]] as const) id = chats.add(id, turn(message, extra as Partial<NewTurn>))!.id;
    const names = (onDevice: boolean, last: number) => chats.attached(id!, onDevice, last).map((files) => files.map(({ name }) => name).join(""));
    expect(names(true, 4)).toEqual(["d", "", "bc", "a"]); expect(names(true, 2)).toEqual(["d", ""]);
    expect(names(false, 4)).toEqual(["d", "", "a"]);
  });

  it("gives the end of a chat that has gone on for long, and more before it when that is asked for", () => {
    let id: string | undefined;
    for (let i = 1; i <= 10; i++) id = chats.add(id, turn(`Q${i}`, { onDevice: i === 2 }))!.id;
    const said = (part: Parameters<Conversations["end"]>[1]) => { const { turns, earlier } = chats.end(id!, part); return [turns.map(({ message }) => message).join(" "), earlier.count, earlier.here]; };
    expect(said({ last: 3 })).toEqual(["Q8 Q9 Q10", 7, true]);
    const from = chats.end(id!, { last: 3 }).turns[0]!.id!;
    chats.add(id, turn("Q11"));
    expect(said({ last: 3, from })).toEqual(["Q8 Q9 Q10 Q11", 7, true]);
    expect(said({ last: 3, from, more: 5 })).toEqual(["Q3 Q4 Q5 Q6 Q7 Q8 Q9 Q10 Q11", 2, true]);
    expect(said({ last: 3, from, more: 50 })).toEqual([Array.from({ length: 11 }, (_, i) => `Q${i + 1}`).join(" "), 0, false]);
    expect(said({ last: 0 })).toEqual(["", 11, true]);
    expect(said({ last: 2, before: from })).toEqual(["Q6 Q7", 5, true]);
    expect(said({ last: 9, before: from, shared: true })).toEqual(["Q1 Q3 Q4 Q5 Q6 Q7", 0, false]);
    // The turn is of another chat or gone, so it is the end again and never all.
    expect(said({ last: 2, from: 9_999, more: 5 })).toEqual(["Q10 Q11", 9, true]);
    expect(chats.end(chats.add(undefined, turn("Other"))!.id, { last: 3 })).toMatchObject({ turns: [{ message: "Other" }], earlier: { count: 0, here: false } });
  });

  it("keeps turns, the last choice of model, and a title", () => {
    const first = chats.add(undefined, turn("Plan the launch\nwith details", { modelId: "claude", context: ["note"], routing: { task: "chat", reason: "First", skipped: [] } }))!;
    expect(first).toMatchObject({ title: "Plan the launch", modelId: "claude", onDevice: false, pinned: false });
    const second = chats.add(first.id, turn("Shorter", { onDevice: true, rules: [3, 1] }))!;
    expect(second).toMatchObject({ id: first.id, title: "Plan the launch", onDevice: true });
    expect(second.modelId).toBeUndefined();
    // Another process, or the next start.
    expect(new Conversations(db).turns(first.id)).toEqual([
      expect.objectContaining({ message: "Plan the launch\nwith details", context: ["note"], routing: { task: "chat", reason: "First", skipped: [] } }),
      expect.objectContaining({ message: "Shorter", onDevice: true, rules: [3, 1] }),
    ]);
    expect([...chats.add(undefined, turn("😀".repeat(100)))!.title]).toHaveLength(80);
    expect(chats.add("gone", turn("x"))).toBeNull();
    expect(chats.list()).toHaveLength(2);
  });

  it("keeps validated Home memory provenance, but old turns have none", () => {
    const memoryContext = { revision:"1", sources:[{system:"memory-forest" as const,instance:"aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",path:"04-stm/fixture.md",line:2,title:"Fixture"}]};
    const {id}=chats.add(undefined,turn("First",{memoryContext}))!;
    chats.add(id,turn("Legacy"));
    const restored=new Conversations(db).turns(id);
    expect(restored[0]?.memoryContext).toEqual(memoryContext);
    expect(restored[1]?.memoryContext).toBeUndefined();
    db.sqlite.prepare("UPDATE conversation_turns SET memory_context = ? WHERE conversation_id = ?").run("{bad",id);
    expect(new Conversations(db).turns(id).every(item=>item.memoryContext===undefined)).toBe(true);
  });

  it("lists pinned ones first and searches titles and messages", () => {
    const a = chats.add(undefined, turn("Alpha"))!, b = chats.add(undefined, turn("Beta 100%"))!, c = chats.add(undefined, turn("Gamma"))!;
    expect(chats.list().map(({ id }) => id)).toEqual([c.id, b.id, a.id]);
    chats.update(a.id, { pinned: true });
    chats.add(b.id, turn("한국어 질문"));
    expect(chats.list().map(({ id }) => id)).toEqual([a.id, b.id, c.id]);
    expect(chats.update(c.id, { title: "  Renamed " })).toMatchObject({ title: "Renamed", pinned: false });
    expect(() => chats.update(c.id, { title: " " })).toThrow("must not be empty");
    expect(chats.update("gone", { pinned: true })).toBeNull();
    for (const [query, ids] of [["gamma", [c.id]], ["renamed", [c.id]], ["한국어", [b.id]], ["beta 질문", [b.id]], ["0%", [b.id]], ["_", []], ["\\", []]] as const) {
      expect(chats.list(query).map(({ id }) => id), query).toEqual(ids);
    }
  });

  it("finds Korean that came from the Finder in parts, and Korean that was typed, by either way of writing it", () => {
    const pasted = chats.add(undefined, turn(`${"회의록 초안.pdf".normalize("NFD")} 요약해 줘`))!, typed = chats.add(undefined, turn("회의록 초안 써 줘"))!;
    for (const form of ["NFC", "NFD"]) expect(chats.list("초안 회의록".normalize(form)).map(({ id }) => id), form).toEqual([typed.id, pasted.id]);
  });

  it("sends earlier turns along, but never the ones that were kept on this computer to another one", () => {
    const { id } = chats.add(undefined, turn("Open"))!;
    chats.add(id, turn("Private", { onDevice: true }));
    chats.add(id, turn("Open again"));
    expect(chats.history(id, false).map(({ text }) => text)).toEqual(["Open", "Re: Open", "Open again", "Re: Open again"]);
    expect(chats.history(id, true).map(({ text }) => text)).toEqual(["Open", "Re: Open", "Private", "Re: Private", "Open again", "Re: Open again"]);
    expect(chats.history(id, true)[2]).toEqual({ from: "user", text: "Private" });
  });

  it("leaves out the oldest turns when a chat gets long", () => {
    const { id } = chats.add(undefined, turn("Oldest"))!;
    for (const name of ["b", "c", "d"]) chats.add(id, turn(name.repeat(5000), { reply: name.repeat(5000) }));
    expect(chats.history(id, false).map(({ text }) => text[0])).toEqual(["c", "c", "d", "d"]);
    chats.add(id, turn("e".repeat(20_000), { reply: "f".repeat(40_000) }));
    const last = chats.history(id, false);
    expect(last.map(({ text }) => text.length)).toEqual([12_000, 12_000]);
  });

  it("deletes a chat with its files, but not those that something else has", () => {
    const file = (name: string, recordId?: string) => db.addAttachment({ name, bytes: Buffer.from("a"), recordId });
    const record = db.createRecord({ type: "note", title: "N", provenance: "user_direct" });
    const [own, shared, kept] = [file("own.txt"), file("shared.txt"), file("kept.txt", record.id)];
    const files = [own, shared, kept].map(({ id, name }) => ({ id, name }));
    const a = chats.add(undefined, turn("A", { files }))!;
    const b = chats.add(undefined, turn("B", { files: [files[1]!] }))!;
    expect(chats.delete(a.id)).toBe(true);
    expect(chats.delete(a.id)).toBe(false);
    const on = ({ relativePath }: { relativePath: string }) => existsSync(join(workspaceDir, relativePath));
    expect([own, shared, kept].map(on)).toEqual([false, true, true]);
    expect(db.sqlite.prepare("SELECT count(*) AS n FROM conversation_turns").get()).toEqual({ n: 1 });
    chats.delete(b.id);
    expect([shared, kept].map(on)).toEqual([false, true]);
  });
});
