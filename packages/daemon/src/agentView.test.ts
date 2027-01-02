import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ForestReadGrants, KEPT_BACK, updateSettings, type CreateRecordInput } from "@solum/core";
import { fromConnection, TIMELINE_OFF_NOTE } from "./agentView.js";
import { createSolumContext, type SolumContext } from "./app.js";
import { inboxForestToolsOf } from "./forestInbox.js";
import { handleMcpRequest } from "./mcp.js";

/**
 * What the user excludes by a word or an app does not go to an agent, in whatever kind of text it is, also when it was saved before
 * they excluded it. The word here is "zanzibar", what goes with it is "4711", and the app is "Heronbank".
 */
const AGENT = "claude-code", LEAK = /zanzibar|4711|heronbank/i;
/** What it says, without the ids: those are made of random letters and numbers, and can say 4711. */
const words = (value: unknown) => JSON.stringify(value).replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "id");
let workspaceDir: string, ctx: SolumContext;

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-agent-view-"));
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  updateSettings(ctx.db, { privacy: { excludeNotificationKeywords: ["zanzibar"], excludeApps: ["Heronbank"] } });
});

afterEach(async () => {
  ctx.db.close();
  await rm(workspaceDir, { recursive: true, force: true });
});

async function ask(method: string, params: Record<string, unknown> = {}): Promise<any> {
  const { result, error } = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method, params: { _meta: { "io.modelcontextprotocol/clientInfo": { name: AGENT, version: "1" } }, ...params } }, ctx, "stdio") as any;
  expect(error, JSON.stringify(error)).toBeUndefined();
  return result;
}
async function tool(name: string, args: Record<string, unknown> = {}): Promise<any> {
  const result = await ask("tools/call", { name, arguments: args });
  expect(result.isError, JSON.stringify(result)).toBe(false);
  // Both forms of the answer are the same.
  expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
  return result.structuredContent;
}
const add = (input: Partial<CreateRecordInput> & { type: CreateRecordInput["type"]; title: string }) => ctx.db.createRecord({ provenance: "user_direct", ...input });
const at = (minute: number, second = 0) => new Date(Date.UTC(2026, 0, 2, 9, minute, second)).toISOString();
const ids = (records: { id?: string; recordId?: string }[]) => records.map((record) => record.id ?? record.recordId);

describe("meetings", () => {
  const meeting = (id: string, title: string, lines: string[], summary = "We ship.") =>
    add({ id, type: "event", title, startAt: at(0), properties: { kind: "meeting" }, body: `Mine\n\n## Summary\n\n${summary}\n\n## Transcript\n\n${lines.map((line, index) => `- [00:0${index}] ${line}`).join("\n")}\n` });

  it("gives the transcript and the summary without the lines that the captions leave out too, and says that some are", async () => {
    meeting("m", "Plans", ["Ana: Hello.", "Ana: The zanzibar code is", "Ben: 4711.", "Ana: Next.", "Ana: And zanzi", "Ana: bar again, 47", "Ana: 11 it was.", "Ana: Bye."], "- We ship.\n- The zanzibar goes to Ben.\n- He has 4711.\n- Done.");
    const read = await tool("meeting_read", { id: "m" });
    expect(JSON.stringify(read)).not.toMatch(/zanzi|bar again|47|11 it was/);
    expect(read).toMatchObject({ title: "Plans", total: 8, keptBack: true, summary: `- We ship.\n${KEPT_BACK}\n\n- Done.` });
    expect(read.lines.map(({ text }: { text: string }) => text)).toEqual(["Hello.", KEPT_BACK, KEPT_BACK, "Next.", KEPT_BACK, KEPT_BACK, KEPT_BACK, "Bye."]);
    // A part that begins after the word leaves out the line behind it too, and one without anything of it says nothing.
    expect((await tool("meeting_read", { id: "m", from: 2, limit: 2 })).lines.map(({ text }: { text: string }) => text)).toEqual([KEPT_BACK, "Next."]);
    // The same meeting as a record has the same lines.
    const { records: [record], keptBack } = await tool("db_get_record", { ids: ["m"] });
    expect([keptBack, record.body.includes("Hello."), record.body.includes("Bye."), record.body.includes("Mine")]).toEqual([true, true, true, true]);
    expect(record.body).not.toMatch(/zanzi|bar again|47|11 it was/);
    expect(record.body.split("\n")).toHaveLength(ctx.db.getRecord("m")!.body.split("\n").length);
  });

  it("says nothing where nothing is left out, and names no meeting whose title has the word", async () => {
    meeting("m", "Plans", ["Ana: Hello."]);
    const clean = { meetings: [{ id: "m", title: "Plans", startAt: at(0), lines: 1, hasSummary: true }] };
    expect([await tool("meeting_read"), await tool("meeting_read", { id: "m" })]).toEqual([clean, { id: "m", title: "Plans", startAt: at(0), summary: "We ship.", total: 1, from: 0, lines: [{ ms: 0, speaker: "Ana", text: "Hello." }] }]);
    meeting("a", "Zanzibar 4711", ["Ana: Hi."]);
    expect(await tool("meeting_read")).toEqual({ ...clean, keptBack: true });
    expect(await tool("meeting_read", { limit: 1 })).toEqual({ ...clean, keptBack: true });
    expect(await tool("meeting_read", { id: "a" })).toEqual({ id: "a", keptBack: true });
  });
});

describe("records", () => {
  beforeEach(() => {
    add({ id: "note", type: "note", title: "Trip", body: "Pack.\n\nThe Zanzibar safe:\n\n4711\n\nCall Ana.", tags: ["home"] });
    add({ id: "titled", type: "note", title: "Zanzibar", body: "One: 1\nTwo: 4711", tags: ["home"] });
    add({ id: "tagged", type: "task", title: "Do it", body: "4711", tags: ["zanzibar", "home"] });
    add({ id: "place", type: "event", title: "Dinner", body: "4711", startAt: at(3), properties: { location: "Zanzibar Street" } });
    add({ id: "section", type: "note", title: "Codes", body: "# Codes\n\n## zanzibar\n\n- a 4711\n\n### More\n\n- b 4711\n\n## Other\n\nFree.", tags: ["home"] });
    add({ id: "shot", type: "capture", title: "Window", body: "words\n\nzanzibar\n\n\n4711", startAt: at(1), properties: { appName: "Notes" } });
    add({ id: "bank", type: "capture", title: "Balance", body: "4711 left", startAt: at(2), properties: { appName: "Heronbank", bundleId: "se.heronbank.app" } });
    add({ id: "free", type: "capture", title: "Free", body: "Nothing here.", startAt: at(4), properties: { appName: "Notes" } });
  });

  it("lists and opens them without what is kept back, and counts nothing of it", async () => {
    const all = await tool("db_query");
    expect(words(all)).not.toMatch(LEAK);
    // One DB has no capture of the screen (#957): the moments are read by db_search and the tools of the Timeline.
    expect(ids(all.records).filter((id) => !id!.includes("-")).sort()).toEqual(["note", "section"]);
    expect([all.total, all.keptBack]).toEqual([ctx.db.countRecords() - 3, true]);
    const texts = Object.fromEntries(all.records.map(({ id, body }: { id: string; body: string }) => [id, body]));
    expect(texts.note).toBe(`Pack.\n\n${KEPT_BACK}\n\n\n\nCall Ana.`);
    // A heading stands for all that is under it.
    expect(texts.section).toBe(`# Codes\n\n${KEPT_BACK}\n\n\n\n\n\n\n\n## Other\n\nFree.`);
    expect(await tool("db_query", { type: "capture", limit: 1 })).toEqual({ records: [], total: 0 });
    expect(ids((await tool("db_search", { query: "Nothing here" })).hits)).toEqual(["free"]);
    const opened = await tool("db_get_record", { ids: ["note", "titled", "tagged", "place", "shot", "bank", "free", "gone"] });
    expect([ids(opened.records), opened.missing, opened.keptBack]).toEqual([["note", "free"], ["gone"], true]);
    expect(words(opened)).not.toMatch(LEAK);
    expect(await tool("db_get_record", { ids: ["free"] })).not.toHaveProperty("keptBack");
  });

  it("does not let a search or a tag tell what is kept back", async () => {
    // A search that said so would tell an agent whether a word that it tries is there.
    const nothing = { records: [], total: 0 };
    for (const args of [{ search: "4711" }, { search: "zanzibar" }, { tag: "zanzibar" }, { search: "Balance" }]) expect(await tool("db_query", args), JSON.stringify(args)).toEqual(nothing);
    for (const args of [{ query: "4711" }, { query: "zanzibar" }, { query: "balance" }, { query: "4711", app: "Heronbank" }]) expect(await tool("db_search", args), JSON.stringify(args)).toEqual({ hits: [] });
    expect(ids((await tool("db_query", { search: "call ana" })).records)).toEqual(["note"]);
    expect(await tool("db_query", { tag: "home" })).toMatchObject({ total: 2 });
    const { hits } = await tool("db_search", { query: "Ana 4711" });
    expect(hits).toMatchObject([{ recordId: "note", excerpt: "Call Ana." }]);
    // Better hits that are kept back take no places.
    for (let i = 0; i < 30; i++) add({ type: "note", title: "Zanzibar osprey", body: "osprey osprey" });
    add({ id: "osprey", type: "note", title: "Birds", body: "One osprey among many other words that make it a worse hit." });
    expect(ids((await tool("db_search", { query: "osprey", limit: 1 })).hits)).toEqual(["osprey"]);
  });

  it("says that there are more instead of a number that would take long to get right", async () => {
    ctx.db.transaction(() => { for (let i = 0; i < 2001; i++) add({ type: "note", title: i % 2 ? "Zanzibar" : "Free", body: "osprey" }); });
    const many = await tool("db_query", { type: "note", limit: 3 });
    expect([many.records.length, many.more, "total" in many, LEAK.test(words(many.records))]).toEqual([3, true, false, false]);
  });

  it("counts by what the user excludes now", async () => {
    updateSettings(ctx.db, { privacy: { excludeNotificationKeywords: [], excludeApps: [] } });
    const open = await tool("db_query", { search: "4711" });
    expect([open.total, "keptBack" in open]).toEqual([5, false]);
    updateSettings(ctx.db, { privacy: { excludeApps: ["Notes"], excludeNotificationKeywords: [] } });
    expect(ids((await tool("db_search", { query: "Balance" })).hits)).toEqual(["bank"]);
    updateSettings(ctx.db, { privacy: { excludeApps: ["Heronbank"], excludeNotificationKeywords: [] } });
    expect(await tool("db_search", { query: "Balance" })).toEqual({ hits: [] });
  });
});

describe("the timeline", () => {
  it("has no frame of an excluded app or with an excluded word, and goes on behind many of them", async () => {
    const shot = (id: string, minute: number, body: string, appName: string) => add({ id, type: "capture", title: "Window", body, startAt: at(minute), properties: { appName } });
    shot("a", 0, "First", "Notes");
    for (let i = 0; i < 250; i++) add({ type: "capture", title: "Balance", body: "4711", startAt: at(1, 0).replace(".000", `.${String(i).padStart(3, "0")}`), properties: { appName: "Heronbank" } });
    // Beyond what a frame shows of its text.
    shot("long", 2, `${"word ".repeat(400)}zanzibar`, "Notes");
    shot("b", 3, "Second", "Notes");
    const newest = await tool("timeline_window");
    expect([ids(newest.frames), newest.older, newest.newer, newest.keptBack]).toEqual([["a", "b"], false, false, true]);
    expect(words(newest)).not.toMatch(LEAK);
    expect(await tool("timeline_window", { before: at(3), id: "b" })).toMatchObject({ frames: [{ id: "a" }], older: false, keptBack: true });
    expect(await tool("timeline_window", { after: at(3), id: "b" })).toEqual({ frames: [], older: true, newer: false });
  });

  it("leaves out what was said with the word and the line after it, there and as records of their own", async () => {
    const said = (id: string, second: number, body: string, appName = "Zoom") => add({ id, type: "capture", title: "Said", body, startAt: at(5, second), endAt: at(5, second + 1), properties: { kind: "transcript", appName } });
    said("s1", 1, "Hello."); said("s2", 3, "The zanzibar code is"); said("s3", 5, "4711"); said("s4", 7, "Bye."); said("s5", 9, "Heron 4711", "Heronbank"); said("s6", 11, "Free.");
    const found = await tool("timeline_lines", { at: at(5, 6) });
    expect([found.lines.map(({ id, text }: { id: string; text: string }) => [id, text]), found.keptBack]).toEqual([[["s1", "Hello."], ["s2", KEPT_BACK], ["s3", KEPT_BACK], ["s4", "Bye."], ["s5", KEPT_BACK], ["s6", "Free."]], true]);
    expect(JSON.stringify(found.lines.map(({ text, app }: { text: string; app: string }) => [text, app]))).not.toMatch(LEAK);
    // The word can be before the first line of a part.
    const later = await tool("timeline_lines", { from: at(5, 5), id: "s3" });
    expect(later.lines[0]).toMatchObject({ id: "s3", text: KEPT_BACK });
    expect((await tool("db_query", { type: "capture" })).records).toEqual([]);
    expect((await tool("db_get_record", { ids: ["s3"] })).records).toEqual([]);
    expect(await tool("db_search", { query: "4711" })).toEqual({ hits: [] });
  });
});

describe("the Timeline switch for agents (#957)", () => {
  const shot = (id: string, minute: number, body: string, appName = "Notes", properties: Record<string, unknown> = {}) =>
    add({ id, type: "capture", title: "Window", body, startAt: at(minute), properties: { appName, ...properties } });
  beforeEach(() => {
    shot("screen", 0, "A secret screen word osprey.");
    shot("said", 5, "Hello from the meeting.", "Zoom", { kind: "transcript", endAt: at(5, 30) });
    add({ id: "note", type: "note", title: "Keep", body: "A record with osprey." });
  });

  it("is on by default, so what was allowed before it stays allowed", async () => {
    expect(ctx.db.sqlite.prepare("SELECT 1 FROM settings WHERE key = 'connections.agentTimelineEnabled'").get()).toBeUndefined();
    expect((await tool("timeline_window")).frames).toMatchObject([{ id: "screen", text: "A secret screen word osprey." }]);
    expect((await tool("timeline_lines", { at: at(5, 15) })).lines).toMatchObject([{ id: "said", text: "Hello from the meeting." }]);
    expect(ids((await tool("db_search", { query: "osprey" })).hits).sort()).toEqual(["note", "screen"]);
    expect(ids((await tool("db_get_record", { ids: ["screen", "note"] })).records).sort()).toEqual(["note", "screen"]);
    expect(await tool("db_search", { query: "hello" })).toMatchObject({ hits: [{ recordId: "said" }] });
  });

  it("gives no text of the screen from any tool once the user switches it off, and says why", async () => {
    updateSettings(ctx.db, { connections: { agentTimelineEnabled: false } });
    expect(await tool("timeline_window")).toEqual({ frames: [], older: false, newer: false, timelineOff: true, note: TIMELINE_OFF_NOTE });
    expect(await tool("timeline_lines", { at: at(5, 15) })).toEqual({ lines: [], timelineOff: true, note: TIMELINE_OFF_NOTE });
    // A search still finds records, and no moment of the screen.
    const searched = await tool("db_search", { query: "osprey" });
    expect([ids(searched.hits), searched.timelineOff, searched.note]).toEqual([["note"], true, TIMELINE_OFF_NOTE]);
    expect(await tool("db_search", { query: "secret", type: "capture" })).toEqual({ hits: [], timelineOff: true, note: TIMELINE_OFF_NOTE });
    expect(await tool("db_search", { query: "secret" })).toEqual({ hits: [], timelineOff: true, note: TIMELINE_OFF_NOTE });
    // A moment is not opened by its id either, though a record is.
    const opened = await tool("db_get_record", { ids: ["screen", "said", "note"] });
    expect([ids(opened.records), opened.missing, opened.timelineOff, opened.note]).toEqual([["note"], [], true, TIMELINE_OFF_NOTE]);
    // No tool of the server gives a word of the screen.
    for (const [name, args] of [
      ["db_query", {}], ["db_query", { type: "capture" }], ["db_query", { search: "osprey" }], ["db_search", { query: "osprey" }],
      ["db_search", { query: "secret" }], ["db_search", { query: "secret", type: "capture" }], ["db_get_record", { ids: ["screen", "said"] }],
      ["timeline_window", {}], ["timeline_window", { around: at(0) }], ["timeline_lines", { at: at(5, 15) }], ["meeting_read", {}], ["settings_get", {}], ["scheduler_list", {}], ["usage_status", { calls: 5 }],
    ] as const) {
      const answer = await tool(name, args as Record<string, unknown>);
      expect(JSON.stringify(answer), `${name} ${JSON.stringify(args)}`).not.toMatch(/secret screen word|Hello from the meeting/);
    }
    // On again, the same tools read the Timeline as before.
    updateSettings(ctx.db, { connections: { agentTimelineEnabled: true } });
    expect((await tool("timeline_window")).frames).toMatchObject([{ id: "screen" }]);
    expect(ids((await tool("db_search", { query: "osprey" })).hits).sort()).toEqual(["note", "screen"]);
  });
});

describe("the memory", () => {
  const PAGE = "02-ltm/plans.md", NAMED = "02-ltm/zanzibar.md", DAILY = "05-daily/2026-12-30.md";
  const TEXT = "# Plans\n\n2026-12-28 osprey one\n\n2026-12-29 the zanzibar osprey\n\n4711 osprey\n\n## Later\n\n2026-12-30 osprey two\n";
  beforeEach(async () => {
    const root = ctx.memoryHub.active.rootDir;
    for (const [page, text] of [[PAGE, TEXT], [NAMED, "# Free\n\n2026-12-28 osprey three 4711\n"], [DAILY, "# Zanzibar day\n\n2026-12-30 osprey 4711\n"]] as const) {
      await mkdir(path.dirname(path.join(root, page)), { recursive: true });
      await writeFile(path.join(root, page), text);
    }
    new ForestReadGrants(ctx.db).grant(AGENT, { scope: { kind: "all" }, mode: "propose" });
  });

  it("gives pages, hits, entries and resources without what is kept back", async () => {
    const page = await tool("memory_read", { path: PAGE });
    expect(page).toMatchObject({ content: `# Plans\n\n2026-12-28 osprey one\n\n${KEPT_BACK}\n\n\n\n## Later\n\n2026-12-30 osprey two\n`, keptBack: true });
    // The lines keep their numbers, and a part knows what stands before it.
    expect((await tool("memory_read", { path: PAGE, lineStart: 7, lineEnd: 11 })).content).toBe(`${KEPT_BACK}\n\n## Later\n\n2026-12-30 osprey two`);
    expect(await tool("memory_read", { path: PAGE, lineStart: 9 })).not.toHaveProperty("keptBack");
    expect((await tool("memory_read", { path: DAILY })).content.trim()).toBe(KEPT_BACK);
    expect((await tool("memory_read", { path: NAMED })).content).toBe(KEPT_BACK);
    // Neither the hit nor that there was one.
    const { hits, ...rest } = await tool("memory_search", { query: "osprey" });
    expect([rest, ids(hits.map(({ path }: { path: string }) => ({ id: path })))]).toEqual([{}, [PAGE]]);
    expect(words(hits)).not.toMatch(LEAK);
    expect((await tool("memory_search", { query: "4711" })).hits).toEqual([]);
    expect((await tool("memory_search", { query: "zanzibar" })).hits).toEqual([]);
    const timeline = await tool("memory_timeline");
    // Without the page of today, which is empty.
    expect([timeline.entries.map(({ date, path }: { date: string; path: string }) => [date, path]).filter(([, page]: string[]) => page === PAGE || LEAK.test(page!) || page === DAILY), timeline.keptBack]).toEqual([[["2026-12-28", PAGE], ["2026-12-30", PAGE]], true]);
    expect(await tool("memory_timeline", { subject: "zanzibar" })).toEqual({ entries: [] });
    const listed = await ask("resources/list");
    expect(listed.resources.map(({ name }: { name: string }) => name)).toEqual(expect.arrayContaining(["Plans", DAILY]));
    expect(words(listed)).not.toMatch(LEAK);
    expect(listed._meta).toEqual({ keptBack: true });
    const uri = listed.resources.find(({ name }: { name: string }) => name === "Plans").uri;
    expect((await ask("resources/read", { uri })).contents[0].text).toBe(page.content);
  });

  it("lets nobody replace a page whole of which they have only a part", async () => {
    const change = (mode: string, page = PAGE) => handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "memory_propose_write", arguments: { path: page, layer: "ltm", content: "# Plans\n\nNew.\n", mode, agent: AGENT } } }, ctx, "stdio") as Promise<any>;
    expect((await change("replace")).error.message).toContain("Append to it instead");
    expect(await ctx.memoryHub.listProposals()).toEqual([]);
    expect([(await change("append")).result.isError, (await change("replace", "02-ltm/new.md")).result.isError]).toEqual([false, false]);
  });

  it("is the same through the inbox", async () => {
    const { agent: { id } } = ctx.inbox.add("pickle", "Pickle"), tools = inboxForestToolsOf(ctx);
    new ForestReadGrants(ctx.db).grant(id, { scope: { kind: "all" }, mode: "propose" });
    const answers = [await tools.read(id, { path: PAGE }), await tools.search(id, { query: "osprey" }), await tools.timeline(id, {})] as any[];
    expect(words(answers)).not.toMatch(LEAK);
    expect(answers.map(({ keptBack }) => keptBack)).toEqual([true, undefined, true]);
    await expect(tools.propose(id, { path: PAGE, layer: "ltm", content: "x", mode: "replace" })).rejects.toThrow("Append to it instead");
  });
});

it("lets nobody change an event that they do not get, or notes of which they have only a part", async () => {
  add({ id: "part", type: "event", title: "Lunch", body: "Table for two.\nThe zanzibar code\n4711", startAt: at(3) });
  add({ id: "whole", type: "event", title: "Zanzibar", startAt: at(3) });
  const change = async (args: object) => { const { isError, structuredContent, content } = await ask("tools/call", { name: "db_change_event", arguments: { agent: AGENT, ...args } }); return isError ? content[0].text as string : structuredContent; };
  expect(await change({ id: "part", body: "New" })).toContain("Leave body out");
  expect(await change({ id: "whole", title: "New" })).toBe(await change({ id: "gone", title: "New" }));
  // It is so already, so the answer has the event.
  const same = await change({ id: "part", title: "Lunch" });
  expect(same.record).toMatchObject({ id: "part", body: `Table for two.\n${KEPT_BACK}\n` });
  ctx.db.updateRecord("part", { body: "Table for two." }, "user");
  // Then it is the user's to say.
  expect(await change({ id: "part", body: "New" })).not.toContain("Leave body out");
});

it("gives a mail with the word to nobody, and of a document only the rest", () => {
  const mail = (id: string, more: object) => ({ id, threadId: "t", from: "a@example.com", subject: "Hello", snippet: "Hi", text: "Hi", labelIds: ["INBOX"], attachments: [], provenance: "mail", ...more });
  const mails = [mail("m1", {}), mail("m2", { subject: "Your zanzibar", text: "It is\n\nhere: 4711" }), mail("m3", { text: "4711\n\nis the zanzibar" }), mail("m4", { attachments: [{ name: "zanzibar.pdf", size: 1 }, { name: "a.pdf", size: 2 }] })];
  const thread = fromConnection(ctx.db, "readThread", { id: "t", subject: "Hello", messages: mails, truncated: false, provenance: "mail" });
  expect(thread).toEqual({ keptBack: true, result: { id: "t", subject: "Hello", truncated: false, provenance: "mail", messages: [mails[0], ...["m2", "m3"].map((id) => ({ id, threadId: "t", provenance: "mail", keptBack: true })), { ...mails[3], attachments: [{ keptBack: true }, { name: "a.pdf", size: 2 }] }] } });
  // With a search, an agent could try one word after the other.
  expect(fromConnection(ctx.db, "search", { messages: mails.slice(0, 3), nextPageToken: "n", provenance: "mail" })).toEqual({ result: { messages: [mails[0]], nextPageToken: "n", provenance: "mail" } });
  expect(fromConnection(ctx.db, "readThread", { id: "t", subject: "zanzibar", messages: mails, provenance: "mail" })).toEqual({ result: { id: "t", provenance: "mail", keptBack: true }, keptBack: true });
  expect(fromConnection(ctx.db, "readDocument", { documentId: "d", title: "Plans", text: "One\nzanzibar\n4711\nTwo", textLength: 21 })).toEqual({ result: { documentId: "d", title: "Plans", text: `One\n${KEPT_BACK}\n\nTwo`, textLength: 21 }, keptBack: true });
  expect(fromConnection(ctx.db, "readRange", { range: "A1:B4", values: [["a", 1], ["zanzibar", null], ["code", 4711], ["b", 2]] })).toEqual({ result: { range: "A1:B4", values: [["a", 1], [KEPT_BACK], [KEPT_BACK], ["b", 2]] }, keptBack: true });
  const clean = { id: "e", summary: "Lunch", attendees: [{ email: "a@example.com" }], start: { date: "2026-01-02" } };
  expect(fromConnection(ctx.db, "getEvent", clean)).toEqual({ result: clean });
});

it("gives the runs of jobs without the titles that are kept back", async () => {
  add({ type: "task", title: "Water the plants", dueAt: new Date().toISOString() });
  const { id } = add({ type: "task", title: "Free", dueAt: new Date().toISOString() });
  ctx.db.updateRecord(id, { title: "Open the zanzibar safe" }, "user");
  // The brief leaves out what is excluded when it is made, and this was made before.
  updateSettings(ctx.db, { privacy: { excludeNotificationKeywords: [] } });
  await ctx.scheduler.runJobNow("brief", ctx.memoryHub);
  await ctx.scheduler.toggleJob("backup", true);
  expect((await ctx.scheduler.runJobNow("backup", ctx.memoryHub)).problems).toHaveLength(1);
  expect(JSON.stringify(await tool("scheduler_list"))).toMatch(LEAK);
  updateSettings(ctx.db, { privacy: { excludeNotificationKeywords: ["zanzibar"] } });
  const listed = await tool("scheduler_list");
  expect(words(listed)).not.toMatch(LEAK);
  // Why a run failed is in its summary. The parts of it are for the app.
  expect(JSON.stringify(listed)).toContain("Choose a folder for backups first."); expect(JSON.stringify(listed)).not.toMatch(/problems/i);
  expect([listed.keptBack, JSON.stringify(listed).includes("Water the plants")]).toEqual([true, true]);
});
