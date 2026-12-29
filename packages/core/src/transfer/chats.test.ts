import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Conversations } from "../db/conversations.js";
import { OneDb } from "../db/oneDb.js";
import { importChats, previewChats } from "./chats.js";
import { writeZip } from "./zip.js";

let dir: string, db: OneDb, chats: Conversations;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-chats-")); db = new OneDb({ workspaceDir: join(dir, "workspace") }); chats = new Conversations(db); });
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

type Part = string | object;
const said = (role: string, parts: Part[], more: object = {}) => ({ author: { role }, create_time: 1_700_000_000, content: { content_type: parts.every((part) => typeof part === "string") ? "text" : "multimodal_text", parts }, metadata: { model_slug: "gpt-5" }, recipient: "all", ...more });
/** Each message is an answer to the one before. `others` are branches that were left. */
const gpt = (id: string, messages: (object | null)[], more: object = {}, others: Record<string, object> = {}) => ({
  conversation_id: id, title: `Chat ${id}`, create_time: 1_700_000_000, update_time: 1_700_000_500.5, current_node: `n${messages.length - 1}`,
  mapping: { ...Object.fromEntries(messages.map((message, i) => [`n${i}`, { id: `n${i}`, message, parent: i ? `n${i - 1}` : null, children: i < messages.length - 1 ? [`n${i + 1}`] : [] }])), ...others }, ...more,
});
const claude = (uuid: string, messages: object[], more: object = {}) => ({ uuid, name: "", created_at: "2026-01-02T03:04:05.678901Z", updated_at: "2026-02-02T00:00:00Z", account: { uuid: "a" }, chat_messages: messages, ...more });
const human = (text: string, more: object = {}) => ({ sender: "human", text, content: [{ type: "text", text }], created_at: "2026-01-02T03:04:05Z", ...more }), answers = (text: string, more: object = {}) => ({ ...human(text), sender: "assistant", ...more });
const zipped = (files: Record<string, unknown>) => ({ files: [{ path: "export.zip", contentBase64: writeZip(Object.entries(files).map(([path, content]) => ({ path, bytes: Buffer.from(typeof content === "string" ? content : JSON.stringify(content)) }))).toString("base64") }] });
const bring = async (source: Parameters<typeof previewChats>[1]) => importChats(db, source, (await previewChats(db, source)).receipt);
const plain = (id: string) => chats.turns(id).map(({ message, reply }) => [message, reply]);

it("takes what ChatGPT shows: the last branch, without what was hidden, thought or done by tools", async () => {
  const chat = gpt("a", [
    null, said("system", ["You are ChatGPT"]), said("user", ["About me"], { metadata: { is_visually_hidden_from_conversation: true } }), said("user", ["My profile"], { content: { content_type: "user_editable_context", parts: ["x"] } }),
    said("user", ["What is this?", { content_type: "image_asset_pointer", asset_pointer: "file://1" }], { metadata: { attachments: [{ name: "heron.png" }] } }),
    said("assistant", ["search"], { recipient: "web" }), said("tool", ["pages"]), said("assistant", [], { content: { content_type: "thoughts", thoughts: [] } }),
    said("assistant", ["A heron.\ue200cite\ue202turn0search1\ue201"]), said("assistant", ["It flies【4:0†birds.pdf】."]),
    said("user", [{ content_type: "audio_transcription", text: "How far?" }]), said("assistant", ["print(1)"], { content: { content_type: "code", text: "print(1)" } }),
  ], {}, { left: { id: "left", message: said("assistant", ["REPLACED"]), parent: "n4", children: [] } });
  const source = zipped({ "conversations.json": [chat], "chat.html": "<html>", "file-1.png": "x" }), preview = await previewChats(db, source);
  expect(preview).toMatchObject({ counts: { create: 1, add: 0, same: 0, changed: 0 }, leftOut: 0, files: 2, steps: 2, since: "2023-11-14T22:13:20.000Z", until: "2023-11-14T22:21:40.500Z", chats: [{ title: "Chat a", from: "chatgpt", action: "create", turns: 2, added: 2 }] });
  // Looking writes nothing.
  expect(chats.list()).toEqual([]);
  expect(await importChats(db, source, preview.receipt)).toEqual({ created: 1, grown: 0 });
  const [made] = chats.list();
  expect(made).toMatchObject({ title: "Chat a", importedFrom: "chatgpt", onDevice: false, createdAt: "2023-11-14T22:13:20.000Z", updatedAt: "2023-11-14T22:21:40.500Z" }); expect(made).not.toHaveProperty("modelId");
  expect(plain(made!.id)).toEqual([["What is this?", "A heron.\n\nIt flies."], ["How far?", "```\nprint(1)\n```"]]);
  expect(chats.turns(made!.id)[0]).toMatchObject({ modelUsed: "ChatGPT (gpt-5)", files: [{ id: "", name: "heron.png" }], imported: true });
});

it("finds the way without a last message, and never goes in circles", async () => {
  const circle = { ...gpt("c", [said("user", ["a"]), said("assistant", ["b"])]) }; (circle.mapping.n0 as { parent: string }).parent = "n1";
  await bring(zipped({ "conversations.json": [gpt("a", [null, said("user", ["Hi"]), said("assistant", ["Hello"])], { current_node: null }), circle] }));
  expect(chats.list().map(({ id }) => plain(id))).toEqual(expect.arrayContaining([[["Hi", "Hello"]], [["a", "b"]]]));
  expect(chats.list()).toHaveLength(2);
});

it("takes the texts of Claude with what was attached, by the last branch", async () => {
  const zero = "00000000-0000-4000-8000-000000000000";
  await bring({ files: [{ path: "conversations.json", contentBase64: Buffer.from(JSON.stringify([
    claude("a", [
      human("Read this", { attachments: [{ file_name: "notes.txt", extracted_content: "Herons nest" }, { file_name: "big.pdf" }], files: [{ file_name: "photo.png" }] }),
      answers("", { content: [{ type: "thinking", thinking: "hm" }, { type: "text", text: "Done." }, { type: "tool_use", name: "x", input: {} }, { type: "tool_result", content: [] }, { type: "text", text: "Really." }] }),
      human("No answer to this"),
    ]),
    claude("b", [human("One", { uuid: "1", parent_message_uuid: zero }), answers("OLD", { uuid: "2", parent_message_uuid: "1" }), answers("New", { uuid: "3", parent_message_uuid: "1" })], { name: "Branches" }),
    claude("old", [{ sender: "human", text: "Only text", created_at: "x" }, { sender: "assistant", text: "Yes" }], { name: "Old" }),
    claude("empty", []), { something: "else" },
  ])).toString("base64") }] });
  const by = new Map(chats.list().map((chat) => [chat.title, chat]));
  expect([...by.keys()].sort()).toEqual(["Branches", "Old", "Read this"]);
  expect(plain(by.get("Read this")!.id)).toEqual([["Read this", "Done.\n\nReally."], ["No answer to this", ""]]);
  expect(chats.turns(by.get("Read this")!.id)[0]).toMatchObject({ files: [{ name: "notes.txt" }, { name: "big.pdf" }, { name: "photo.png" }], context: ["notes.txt\nHerons nest"], createdAt: "2026-01-02T03:04:05.000Z" });
  expect(plain(by.get("Branches")!.id)).toEqual([["One", "New"]]); expect(plain(by.get("Old")!.id)).toEqual([["Only text", "Yes"]]);
});

it("brings nothing twice, adds what is new, and leaves a chat alone that went on here", async () => {
  const first = [said("user", ["Hi"]), said("assistant", ["Hel"])], whole = [said("user", ["Hi"]), said("assistant", ["Hello"]), said("user", ["More"]), said("assistant", ["Sure"])];
  const source = (messages: object[]) => zipped({ "conversations-000.json": [gpt("a", messages)], "conversations-001.json": [gpt("b", messages)] });
  expect(await bring(source(first))).toEqual({ created: 2, grown: 0 }); expect(await bring(source(first))).toEqual({ created: 0, grown: 0 });
  const [one, two] = chats.list(); chats.update(one!.id, { title: "Mine", pinned: true });
  chats.add(two!.id, { message: "Here", reply: "Yes", modelUsed: "claude", onDevice: false, context: [], files: [] });
  expect((await previewChats(db, source(whole))).chats.map(({ action, added }) => [action, added]).sort()).toEqual([["add", 1], ["changed", 0]]);
  expect(await bring(source(whole))).toEqual({ created: 0, grown: 1 });
  expect([plain(one!.id), chats.get(one!.id)]).toEqual([[["Hi", "Hello"], ["More", "Sure"]], expect.objectContaining({ title: "Mine", pinned: true })]);
  expect(plain(two!.id)).toEqual([["Hi", "Hel"], ["Here", "Yes"]]);
  // Changed there: what is here stays.
  expect((await previewChats(db, source([said("user", ["Other"]), said("assistant", ["x"])]))).counts).toEqual({ create: 0, add: 0, same: 0, changed: 2 });
  // Of a chat that is in two parts of an export, the newer one counts.
  expect((await previewChats(db, zipped({ "conversations-0.json": [gpt("z", whole, { update_time: 1_700_000_900 })], "conversations-1.json": [gpt("z", first)] }))).chats).toMatchObject([{ turns: 2 }]);
});

it("never writes over an attached text, and tells when it has changed there", async () => {
  const file = (extracted_content: string, name = "notes.txt") => ({ attachments: [{ file_name: name, extracted_content }] });
  const source = (...messages: object[]) => zipped({ "conversations.json": [claude("a", messages)] });
  const more = [human("More"), answers("Sure")], whole = () => chats.turns(chats.list()[0]!.id);
  await bring(source(human("Read", file("ORIGINAL")), answers("Done")));
  const [before] = whole();
  for (const changed of [file("REPLACED"), file("ORIGINAL", "other.txt"), {}]) {
    const other = source(human("Read", changed), answers("Done"), ...more), preview = await previewChats(db, other);
    expect(preview).toMatchObject({ counts: { create: 0, add: 0, same: 0, changed: 1 }, chats: [{ action: "changed", added: 0 }] });
    expect(await importChats(db, other, preview.receipt)).toEqual({ created: 0, grown: 0 });
    expect(whole()).toEqual([before]);
  }
  // It has only grown: what is here is not touched, whatever else the export says about it now.
  expect(await bring(source(human("Read", { ...file("ORIGINAL"), created_at: "2020-01-01T00:00:00Z" }), answers("Done"), ...more))).toEqual({ created: 0, grown: 1 });
  expect(whole()).toEqual([before, expect.objectContaining({ message: "More", reply: "Sure" })]);
});

it("takes what came behind the last answer, also a file", async () => {
  await bring(zipped({ "conversations.json": [gpt("a", [said("user", ["Hi"], { metadata: {} })])] }));
  const id = chats.list()[0]!.id, { createdAt } = chats.turns(id)[0]!;
  const answered = [said("user", ["Hi"], { metadata: {} }), said("assistant", ["Look"], { metadata: { model_slug: "gpt-5", attachments: [{ name: "plan.pdf" }] } })];
  expect(await bring(zipped({ "conversations.json": [gpt("a", answered)] }))).toEqual({ created: 0, grown: 1 });
  expect(chats.turns(id)).toEqual([expect.objectContaining({ message: "Hi", reply: "Look", modelUsed: "ChatGPT (gpt-5)", files: [{ id: "", name: "plan.pdf" }], createdAt })]);
  expect(await bring(zipped({ "conversations.json": [gpt("a", answered)] }))).toEqual({ created: 0, grown: 0 });
});

it("writes all that was shown or nothing", async () => {
  const source = zipped({ "conversations.json": [gpt("a", [said("user", ["Hi"])]), gpt("b", [said("user", ["Ho"])])] }), { receipt } = await previewChats(db, source);
  await expect(importChats(db, zipped({ "conversations.json": [gpt("a", [said("user", ["Hi"])])] }), receipt)).rejects.toThrow("have changed since the preview");
  db.sqlite.exec("CREATE TRIGGER stop BEFORE INSERT ON conversation_turns WHEN new.message = 'Ho' BEGIN SELECT RAISE(ABORT, 'disk is full'); END");
  await expect(importChats(db, source, receipt)).rejects.toThrow("disk is full"); expect(chats.list()).toEqual([]);
  db.sqlite.exec("DROP TRIGGER stop"); await importChats(db, source, receipt);
  await expect(importChats(db, source, receipt)).rejects.toThrow("have changed since the preview"); expect(chats.list()).toHaveLength(2);
});

it("reads a folder, a file or a zip of this computer, and says why it cannot", async () => {
  const at = (...parts: string[]) => join(dir, ...parts), data = JSON.stringify([gpt("a", [said("user", ["Hi"])])]);
  mkdirSync(at("folder", "conversations.json.d"), { recursive: true }); writeFileSync(at("folder", "conversations-000.json"), data); writeFileSync(at("folder", "user.json"), "{}"); writeFileSync(at("chats.json"), data);
  writeFileSync(at("a.zip"), writeZip([{ path: "x/conversations.json", bytes: Buffer.from(data) }]));
  for (const path of [at("folder"), at("chats.json"), at("a.zip")]) expect((await previewChats(db, { path })).counts.create, path).toBe(1);
  writeFileSync(at("bad.json"), "[{"); writeFileSync(at("other.json"), '[{"a":1}]');
  for (const [path, message] of [["x", "whole path"], [at("none"), "There is no folder"], [at("bad.json"), "damaged"], [at("other.json"), "no chats of ChatGPT or Claude"]] as const) await expect(previewChats(db, { path }), path).rejects.toThrow(message);
  await expect(previewChats(db, zipped({ "notes.md": "x" }))).rejects.toThrow("no chats of ChatGPT or Claude");
});

it("marks what goes along when the chat goes on, and leaves out what is empty", async () => {
  await bring(zipped({ "conversations.json": [gpt("a", [said("assistant", ["Welcome"]), said("user", ["Send it to Kim"])])] }));
  const [{ id } = { id: "" }] = chats.list();
  chats.add(id, { message: "Here", reply: "Yes", modelUsed: "claude", onDevice: false, context: [], files: [] });
  expect(chats.history(id, false)).toEqual([{ from: "assistant", text: "Welcome", imported: true }, { from: "user", text: "Send it to Kim", imported: true }, { from: "user", text: "Here" }, { from: "assistant", text: "Yes" }]);
});

it("refuses chosen chats whose Base64 is malformed, instead of importing what Buffer.from makes of it", async () => {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  // JSON allows a space at the end; with it the last Base64 character carries unused bits.
  const json = JSON.stringify([gpt("a", [said("user", ["Hi"]), said("assistant", ["Hello"])])]), text = json.length % 3 === 2 ? json : json + " ";
  const canonical = Buffer.from(text).toString("base64"), bare = canonical.replace(/=+$/, ""), last = alphabet.indexOf(bare.at(-1)!);
  const wrongBits = bare.slice(0, -1) + alphabet[last | 1] + canonical.slice(bare.length);
  expect(Buffer.from(wrongBits, "base64").toString()).toBe(text);
  const source = (contentBase64: string, path = "conversations.json") => ({ files: [{ path, contentBase64 }] });
  for (const contentBase64 of [canonical, bare, `data:application/json;base64,${canonical}`]) expect((await previewChats(db, source(contentBase64))).counts.create, contentBase64).toBe(1);
  for (const [contentBase64, path] of [[wrongBits, "conversations.json"], [canonical.slice(0, 4) + "%" + canonical.slice(4), "conversations.json"], [canonical + "=", "conversations.json"], ["A", "conversations.json"], ["not base64!", "export.zip"]] as const) {
    await expect(previewChats(db, source(contentBase64, path)), contentBase64).rejects.toThrow(`This file is not valid base64: ${path}`);
  }
  expect(chats.list()).toEqual([]);
});
