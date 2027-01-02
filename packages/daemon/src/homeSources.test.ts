import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { localTimeText, RecordSearch, updateSettings } from "@solum/core";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { parseHomeReadCall, runHomeReadTools } from "./homeReadTools.js";
import { mayGoToMessenger } from "./channelPlace.js";
import { questionFacts, sourceRules } from "./homeSources.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

let dir: string, ctx: SolumContext, server: Server;
type Sent = { system: string; prompt: string };
const sent = (): Sent[] => existsSync(join(dir, "log")) ? JSON.parse(readFileSync(join(dir, "log"), "utf8")) : [];
const answer = (text: string) => ({ answer: text });

/** A stand-in for a model on a stubbed PATH: says these one after another and keeps what it was sent. `wait` holds the reply back until the file "go" is there. */
function script(...replies: Record<string, unknown>[]) {
  writeFileSync(join(dir, "claude"), `#!${process.execPath}
const fs=require("node:fs"),log=${JSON.stringify(join(dir, "log"))},replies=${JSON.stringify(replies)};
const calls=fs.existsSync(log)?JSON.parse(fs.readFileSync(log,"utf8")):[];
calls.push({prompt:fs.readFileSync(0,"utf8"),system:fs.readFileSync("instructions.txt","utf8")});fs.writeFileSync(log,JSON.stringify(calls));
const {wait,...reply}=replies[calls.length-1]??{answer:"UNEXPECTED"};
const say=()=>console.log(JSON.stringify({type:"result",is_error:false,result:reply.plain??JSON.stringify(reply)}));
if(!wait)say();else{const look=()=>fs.existsSync(${JSON.stringify(join(dir, "go"))})?say():setTimeout(look,20);look()}
`);
  runnable(join(dir, "claude"));
}
async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}${route}`, {
    method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey }, ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  return { status: response.status, data: await response.json() };
}
async function ask(message: string, more: object = {}) {
  const { data } = await call("GET", "/api/home/conversation");
  const draft = await call("PATCH", "/api/home/draft", { value: message, modelId: "claude", onDevice: false, attachmentIds: [], ...more, expectedRevision: data.draft.revision });
  return call("POST", "/api/home/ask", { message, modelId: "claude", onDevice: false, attachmentIds: [], expectedRevision: draft.data.draft.revision, ...more });
}
const sentUntil = (count: number) => vi.waitFor(() => { expect(sent()).toHaveLength(count); }, { timeout: 8000 });
const page = (path: string, text: string) => { const at = join(ctx.memoryHub.rootDir, path); mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, text); };
const capture = (at: string, appName: string, title: string, body: string) => ctx.db.createRecord({ type: "capture", title, body, startAt: at, provenance: "ocr", properties: { appName } });
const note = (title: string, body: string) => ctx.db.createRecord({ type: "note", title, body, provenance: "user_direct" });
const MEETING = `준비한 안건 셋.\n\n## 요약\n\n출시 이야기\n\n## 대화 내용\n\n- [00:05] 민수: 안녕하세요\n- [12:30] 지영: 출시일은 1월 20일로 정합시다\n- [12:41] 민수: 좋습니다\n${Array.from({ length: 60 }, (_, index) => `- [${20 + index}:00] 민수: ${index}번째 다른 이야기가 길게 이어집니다 그리고 또 이어집니다`).join("\n")}\n- [1:25:10] 지영: 포스터 색은 남색으로 해요\n`;
const meeting = () => ctx.db.createRecord({ type: "event", title: "화요일 제품 회의", body: MEETING, startAt: "2026-12-22T10:00:00", provenance: "user_direct", properties: { kind: "meeting" } });

beforeEach(async () => {
  // A Wednesday. Only the clock stands still.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 30, 9) });
  dir = mkdtempSync(join(tmpdir(), "solum-sources-"));
  for (const [key, value] of [["HOME", dir], ["USERPROFILE", dir], ["PATH", dir], ["OLLAMA_HOST", "127.0.0.1:1"], ["SOLUM_CREDENTIALS", "file"]] as const) vi.stubEnv(key, value);
  script();
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0, finishRestore: true });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => { server.close(() => resolve()); });
  ctx.db.close();
  vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

describe("one question over everything", () => {
  it("looks in notes, a meeting, the screen and memory in one step, and leads to the exact line, second, capture and page", async () => {
    const other = note("출시 메모", "첫 줄\n출시일을 1월 27일로 바꿈"), talk = meeting(), screen = capture("2026-12-22T15:00:00", "Slack", "#launch", "지영: 출시일 1월 20일 공지했어요");
    capture("2026-12-10T15:00:00", "Slack", "#launch", "예전 출시일 이야기");
    page("02-ltm/launch.md", "# 출시\n\n출시일은 마케팅과 맞춘다.\n");
    script({ tool: "search_everything", queries: ["출시일"], since: "2026-12-22", until: "2026-12-30" }, answer("회의에서는 1월 20일이었고 [R2], 지금은 1월 27일입니다 [R1]. [M1]"));
    const { status, data } = await ask("지난주 화요일 회의에서 정한 출시일이 지금도 맞아?".normalize("NFD"));
    expect(status, data.error).toBe(200);
    expect(data.recordContext.sources).toEqual([
      expect.objectContaining({ recordId: other.id, line: 2, cited: true }),
      expect.objectContaining({ recordId: talk.id, line: 10, ms: 750_000, cited: true }),
      expect.objectContaining({ recordId: screen.id, type: "capture", at: "2026-12-22T15:00:00", cited: false }),
    ]);
    expect(data.memoryContext.sources).toEqual([expect.objectContaining({ path: "02-ltm/launch.md", line: 3 })]);
    expect(data.tools.flatMap((step: { looked: object[] }) => step.looked)).toEqual([{ place: "records", found: 1 }, { place: "meetings", found: 1 }, { place: "captures", found: 1 }, { place: "memory", found: 1 }]);
    const [first, second] = sent();
    expect(first!.system).toMatch(/On the user's computer: Wednesday, 2026-12-30, 09:00 \(.+\)\. In the question, "지난주 화요일" is 2026-12-22\./);
    expect(first!.prompt).not.toContain("1월 27일");
    expect(second!.prompt).toContain("matched at 12:30 of the recording");
    expect(second!.prompt).toContain("app: Slack");
    expect(second!.prompt).not.toContain("예전 출시일");
    expect(sent()).toHaveLength(2);
    // It is there again after a look at the saved turn.
    expect((await call("GET", "/api/home/conversation")).data.turns[0].recordContext).toEqual(data.recordContext);
  });

  it("says of an event when its calendar was read last, once that has stopped", async () => {
    const { id } = ctx.db.createRecord({ type: "event", title: "Heron talk", body: "In the old hall", startAt: "2026-12-31T10:00:00", provenance: "web" });
    ctx.db.sqlite.exec(`INSERT INTO calendar_accounts (id, kind, name, host, secret_file, enabled, created_at, problem) VALUES ('a', 'ics', 'Team', 'h', 'f', 1, '', '{"at":"2026-12-29T00:00:00.000Z","signIn":true}');
      INSERT INTO calendars (id, account_id, href, name, chosen, synced_at) VALUES ('c', 'a', '', 'Team', 1, '2026-12-28T23:00:00.000Z');`);
    ctx.db.sqlite.prepare("INSERT INTO calendar_events (calendar_id, uid, day, href, record_id, starts, seen) VALUES ('c', 'u', '', '', ?, 0, '{}')").run(id);
    note("Heron", "They nest near the hall");
    script({ tool: "search_everything", queries: ["hall"] }, answer("In the old hall [R1]"));
    expect((await ask("Where is the heron talk?")).status).toBe(200);
    const { results } = JSON.parse(sent()[1]!.prompt) as { results: string[] };
    expect(results.map((text) => [text.includes("Heron talk"), text.includes("was last read 2026-12-28T23:00:00.000Z and cannot be read since")]).sort()).toEqual([[false, false], [true, true]]);
  });

  it("says which task is done, archived or open, and finds the open ones when more finished ones match", async () => {
    for (let index = 0; index < 8; index++) ctx.db.createRecord({ type: "task", title: `Old dentist ${index}`, body: "dentist", status: "done", dueAt: "2026-12-01", provenance: "user_direct" });
    ctx.db.createRecord({ type: "task", title: "Change the dentist", body: "dentist", status: "archived", provenance: "user_direct" });
    ctx.db.createRecord({ type: "task", title: "Pay the dentist", body: "dentist", status: "todo", dueAt: "2026-12-31", provenance: "user_direct" });
    script({ tool: "search_records", query: "dentist", state: "open" }, answer("Pay the dentist [R1]."));
    const { status, data } = await ask("What is still open about the dentist?");
    expect(status, data.error).toBe(200);
    const prompt = sent()[1]!.prompt;
    expect(prompt).toContain("Pay the dentist (task, status: open, due 2026-12-31");
    expect(prompt).not.toContain("Old dentist");
    expect(prompt).not.toContain("Change the dentist");
  });

  it("takes a state without a type as tasks only, so captures, notes and events do not fill the answer", async () => {
    for (const { id } of ctx.db.listRecords({ type: "task" })) ctx.db.deleteRecord(id);
    for (let index = 0; index < 60; index++) capture(new Date(Date.parse("2026-12-01T00:00:00Z") + index * 8 * 3_600_000).toISOString().slice(0, 19), "Slack", `Screen ${index}`, "still to do: send the receipt");
    note("Rent note", "still to do: send the receipt");
    ctx.db.createRecord({ type: "event", title: "Rent day", body: "still to do: send the receipt", startAt: "2026-12-31T10:00:00", provenance: "user_direct" });
    for (const title of ["Pay the rent", "Send the receipt", "Check the lease"]) ctx.db.createRecord({ type: "task", title, body: "still to do: send the receipt", status: "todo", provenance: "user_direct" });
    script({ tool: "search_records", query: "", state: "open" }, answer("Three tasks."));
    const { status, data } = await ask("What do I still have to do?");
    expect(status, data.error).toBe(200);
    expect(data.tools[0].looked).toEqual([{ place: "records", found: 3 }]);
    const prompt = sent()[1]!.prompt;
    for (const title of ["Pay the rent", "Send the receipt", "Check the lease"]) expect(prompt).toContain(`${title} (task, status: open`);
    expect(prompt).not.toContain("Screen 0");
    expect(prompt).not.toContain("Rent note");
    expect(prompt).not.toContain("Rent day");
  });

  it("tells a done, an archived and an open task apart, and gives an event its end and place in local time with the zone", async () => {
    ctx.db.createRecord({ type: "task", title: "Book the dentist", body: "dentist", status: "done", provenance: "user_direct" });
    ctx.db.createRecord({ type: "task", title: "Change the dentist", body: "dentist", status: "archived", provenance: "user_direct" });
    ctx.db.createRecord({ type: "task", title: "Pay the dentist", body: "dentist", status: "in_progress", dueAt: "2026-12-31", provenance: "user_direct" });
    ctx.db.createRecord({ type: "event", title: "Dentist", body: "dentist visit", startAt: "2026-12-31T06:00:00.000Z", endAt: "2026-12-31T07:00:00.000Z", properties: { location: "Main Street 1" }, provenance: "user_direct" });
    script({ tool: "search_records", query: "dentist" }, answer("Ok."));
    expect((await ask("What about the dentist?")).status).toBe(200);
    const prompt = sent()[1]!.prompt;
    expect(prompt).toContain("Book the dentist (task, status: done, saved on 2026-12-30 (");
    expect(prompt).toContain("Change the dentist (task, status: archived, saved on 2026-12-30 (");
    expect(prompt).toContain("Pay the dentist (task, status: in progress, due 2026-12-31");
    expect(prompt).toContain("Dentist (event, status: open, starts " + localTimeText("2026-12-31T06:00:00.000Z") + ", ends " + localTimeText("2026-12-31T07:00:00.000Z"));
    expect(prompt).toMatch(/place: Main Street 1, last changed /);
  });

  it("gives the same facts to a model that reads for a messenger", async () => {
    ctx.db.createRecord({ type: "task", title: "Pay the dentist", body: "dentist", status: "done", provenance: "user_direct" });
    script({ tool: "search_records", query: "dentist" }, answer("Done."));
    const run = await runHomeReadTools(ctx.db, ctx.memoryHub, { message: "What about the dentist?", modelId: "claude", directReply: true, situation: "A messenger." }, new AbortController().signal, () => {});
    expect(run.steps.some(({ looked }) => looked?.some(({ place, found }) => place === "records" && found === 1))).toBe(true);
    expect(sent()[1]!.prompt).toContain("Pay the dentist (task, status: done, saved on 2026-12-30 (");
  });

  it("goes on with a source as it is now when its status changes while the model thinks", async () => {
    const task = ctx.db.createRecord({ type: "task", title: "Pay the dentist", body: "dentist", status: "todo", provenance: "user_direct" });
    script({ tool: "search_records", query: "dentist" }, { tool: "search_records", query: "pay", wait: true }, answer("It is paid [R1]."));
    const asking = ask("What about the dentist?");
    await sentUntil(2);
    // An order in an answer that is made beside this one can do that.
    ctx.db.updateRecord(task.id, { status: "done" });
    writeFileSync(join(dir, "go"), "");
    expect(await asking).toMatchObject({ status: 200, data: { reply: "It is paid [R1].", recordContext: { sources: [{ recordId: task.id, cited: true }] } } });
    expect(sent().map(({ prompt }) => /status: (\w+)/.exec(prompt)?.[1])).toEqual([undefined, "open", "done"]);
    expect((await call("GET", "/api/home/conversation")).data.turns).toHaveLength(1);
  });

  it("goes on in a long meeting from a line that the model names, as a source with its own second", async () => {
    const talk = meeting(), lines = MEETING.split("\n"), late = lines.findIndex((line) => line.includes("포스터")) + 1;
    script({ tool: "search_records", query: "출시일", type: "meeting" }, { tool: "read_record", source: "R1", line: late }, { tool: "read_record", source: "R2", line: late }, { tool: "read_record", source: "R7" }, answer("남색입니다 [R2]."));
    const { data } = await ask("그 회의에서 포스터 색은 뭐로 했어?");
    expect(data.recordContext.sources).toEqual([expect.objectContaining({ recordId: talk.id, line: 10, cited: false }), expect.objectContaining({ recordId: talk.id, line: late, ms: 5_110_000, cited: true })]);
    expect(sent()[1]!.prompt).not.toContain("남색");
    expect(sent()[2]!.prompt).toContain("남색");
    expect(data.tools.map(({ outcome, text }: { outcome: string; text: string }) => [outcome, text])).toEqual([
      ["answered", expect.any(String)], ["answered", "Returned as [R2]."], ["unused", "You already have the lines from there."], ["unused", "That record was not returned by this turn."],
    ]);
  });

  it("shows some of all that day when only a time is asked about, with the daily page of it", async () => {
    const screens = Array.from({ length: 30 }, (_, index) => capture(`2026-12-22T${String(index % 24).padStart(2, "0")}:${index < 24 ? "00" : "30"}:00`, "Safari", `Page ${index}`, `Text ${index}`));
    page("05-daily/2026-12-22.md", "# Tuesday\n\nWent to the dentist.\n");
    page("05-daily/2026-12-21.md", "# Monday 22\n\nNothing.\n");
    script({ tool: "search_everything", since: "2026-12-22", until: "2026-12-22" }, answer("Dentist [M1]."));
    const { data } = await ask("What did I do on Tuesday of last week?");
    const seen = data.recordContext.sources.map(({ recordId }: { recordId: string }) => screens.find(({ id }) => id === recordId)!.startAt!.slice(11, 13));
    expect(seen).toHaveLength(6);
    expect(Number(seen.at(-1)) - Number(seen[0])).toBeGreaterThan(12);
    expect(data.memoryContext.sources).toEqual([expect.objectContaining({ path: "05-daily/2026-12-22.md" })]);
  });

  it("takes a screen that stood still only once, and both places of one meeting", async () => {
    for (let minute = 0; minute < 4; minute++) capture(`2026-12-22T15:0${minute}:00`, "Figma", "Poster", "포스터 색 고르기");
    const talk = meeting();
    script({ tool: "search_everything", queries: ["출시일", "포스터 색"] }, answer("Ok"));
    const { data } = await ask("출시일과 포스터 색");
    expect(data.recordContext.sources.filter(({ type }: { type: string }) => type === "capture")).toHaveLength(1);
    expect(data.recordContext.sources.filter(({ recordId }: { recordId: string }) => recordId === talk.id).map(({ ms }: { ms: number }) => ms).sort()).toEqual([5_110_000, 750_000]);
  });

  it("stops at its limits and says so to the model", async () => {
    for (let index = 0; index < 20; index++) note(`Plan ${index}`, `budget line ${index} ${"x".repeat(900)}`);
    script(...["budget", "budget line", "plan budget", "budget plan"].map((query) => ({ tool: "search_records", query, type: "note" })), answer("Ok"));
    const { data } = await ask("What is the budget?");
    expect(data.recordContext.sources).toHaveLength(12);
    expect(sent().at(-1)!.prompt).toContain("This turn can take no more sources.");
    expect(sent().at(-1)!.prompt.length).toBeLessThan(40_000);
  });
});

describe("what a source may not bring", () => {
  it("keeps back a capture of an app and with words that are excluded since, tells the user how many and the model nothing", async () => {
    capture("2026-12-22T15:00:00", "KakaoTalk", "Kim", "sushi place HIDDEN-APP");
    capture("2026-12-22T16:00:00", "Mail", "Inbox", "sushi place, your one-time code HIDDEN-WORD");
    const open = capture("2026-12-22T17:00:00", "Safari", "Map", "sushi place in Mapo");
    updateSettings(ctx.db, { privacy: { excludeApps: ["kakaotalk"] } });
    script({ tool: "search_everything", queries: ["sushi place"] }, answer("Mapo [R1]."));
    const { data } = await ask("Which sushi place was it?");
    expect(data.recordContext.sources.map(({ recordId }: { recordId: string }) => recordId)).toEqual([open.id]);
    expect(data.tools[0].keptBack).toBe(2);
    expect(JSON.stringify(sent())).not.toMatch(/HIDDEN|keptBack|kept back/);
  });

  it("keeps the place of an event back from a messenger when the user excludes a word in it", async () => {
    ctx.db.createRecord({ type: "event", title: "Pick up the parcel", body: "The parcel is at the gate", startAt: "2026-12-31T06:00:00.000Z", properties: { location: "Gate B, the verification code is 4417" }, provenance: "user_direct" });
    updateSettings(ctx.db, { privacy: { excludeNotificationKeywords: ["verification code"] } });
    script({ tool: "search_records", query: "parcel" }, answer("The parcel is at the gate."));
    const run = await runHomeReadTools(ctx.db, ctx.memoryHub, { message: "Where is the parcel?", modelId: "claude", directReply: true, situation: "A messenger.", allow: mayGoToMessenger(ctx.db) }, new AbortController().signal, () => {});
    expect(run.steps[0]).toMatchObject({ keptBack: 1, outcome: "answered" });
    expect(run.snippets.join("\n")).not.toMatch(/4417|Gate B|verification code|Pick up the parcel/);
    expect(sent()[1]!.prompt).not.toMatch(/4417|Gate B|verification code|Pick up the parcel/);
  });

  it("leaves out what was said in a meeting with a word that is excluded, and the line after it", async () => {
    ctx.db.createRecord({ type: "event", title: "Call", body: "## Transcript\n\n- [00:01] Ana: the wifi is easy\n- [00:05] Ana: my verification code is\n- [00:07] Ana: HIDDEN-CODE\n- [00:12] Ben: thanks for the wifi\n", startAt: "2026-12-29T10:00:00", provenance: "user_direct", properties: { kind: "meeting" } });
    script({ tool: "search_records", query: "wifi", type: "meeting" }, answer("Ok [R1]."));
    await ask("What about the wifi?");
    expect(sent()[1]!.prompt).toContain("thanks for the wifi");
    expect(sent()[1]!.prompt).not.toMatch(/HIDDEN-CODE|verification code is/);
  });

  it.each([
    ["an app is excluded", () => { updateSettings(ctx.db, { privacy: { excludeApps: ["safari"] } }); }],
    ["a source is deleted", () => { ctx.db.deleteRecord(ctx.db.listRecords({ type: "capture" })[0]!.id); }],
    ["Home is kept on this computer", () => { updateSettings(ctx.db, { privacy: { homeLocalOnly: true } }); }],
  ])("sends nothing more when %s while the model thinks", async (_, change) => {
    capture("2026-12-22T17:00:00", "Safari", "Map", "sushi place FOUND");
    script({ tool: "search_everything", queries: ["sushi place"] }, { tool: "search_records", query: "Mapo", wait: true }, answer("no"));
    const asking = ask("Which sushi place was it?");
    await sentUntil(2);
    change();
    writeFileSync(join(dir, "go"), "");
    expect((await asking).status).toBeGreaterThanOrEqual(400);
    expect(sent()).toHaveLength(2);
    expect((await call("GET", "/api/home/conversation")).data.turns).toEqual([]);
  });

  it("reads and keeps nothing more once Solum is incognito", async () => {
    capture("2026-12-22T17:00:00", "Safari", "Map", "sushi place FOUND");
    script({ tool: "search_records", query: "nothing", wait: true }, answer("no"));
    const asking = ask("Which sushi place was it?");
    await sentUntil(1);
    const search = vi.spyOn(RecordSearch.prototype, "search");
    expect((await call("PUT", "/api/incognito", { reads: true })).status).toBe(200);
    writeFileSync(join(dir, "go"), "");
    expect((await asking).status).toBeGreaterThanOrEqual(400);
    expect(search).not.toHaveBeenCalled();
    expect(sent()).toHaveLength(1);
  });

  it("gives an earlier private turn to no model of a company, and its words to no search of it", async () => {
    expect((await ask("PRIVATE-TURN sushi", { modelId: "solum-local", onDevice: true })).status).toBe(200);
    script({ tool: "search_everything", queries: ["sushi"] }, answer("Ok"));
    const { data } = await ask("Which sushi place?");
    expect(data.reply).toBe("Ok");
    expect((await call("GET", "/api/home/conversation")).data.turns).toHaveLength(2);
    expect(JSON.stringify(sent())).not.toMatch(/PRIVATE/);
  });
});

describe("nothing there, and not looked", () => {
  it("tells the answer apart from a place that could not be searched", async () => {
    note("Other", "unrelated");
    vi.spyOn(ctx.memoryHub.active, "search").mockRejectedValue(Object.assign(new Error("EACCES: /secret/path"), { code: "EACCES" }));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    script({ tool: "search_everything", queries: ["zebra"] }, { done: true }, { plain: "I found nothing, and could not look in the memory." });
    const { status, data } = await ask("Where did I see the zebra?");
    expect(status, data.error).toBe(200);
    expect(data.tools.flatMap((step: { looked: object[] }) => step.looked)).toEqual([{ place: "records", found: 0 }, { place: "meetings", found: 0 }, { place: "captures", found: 0 }, { place: "memory", found: null }]);
    expect(data.recordContext).toBeUndefined();
    expect(sent()[1]!.prompt).toContain("could not be searched now");
    expect(sent()[1]!.prompt).toContain("No screen capture is kept on this computer.");
    expect(JSON.stringify([sent(), data])).not.toContain("/secret/path");
    const last = JSON.stringify(sent()[2]);
    expect(last).toContain("Nothing that matches was found in: notes, tasks and events; meetings; screen history.");
    expect(last).toContain("These could not be searched: memory.");
  });

  it("goes on with memory when the records cannot be searched", async () => {
    page("02-ltm/zebra.md", "# Zebra\n\nIn the zoo.\n");
    vi.spyOn(RecordSearch.prototype, "search").mockRejectedValue(new Error("database disk image is malformed"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    script({ tool: "search_everything", queries: ["zebra"] }, answer("In the zoo [M1]."));
    const { data } = await ask("Where did I see the zebra?");
    expect(data.reply).toBe("In the zoo [M1].");
    expect(data.tools.map(({ outcome }: { outcome: string }) => outcome)).toEqual(["unused", "answered"]);
  });

  it("has nothing to say when nobody looked", () => {
    expect(sourceRules({ snippets: [], steps: [] })).toBeUndefined();
    expect(sourceRules({ snippets: ["[R1] x"], steps: [{ server: "One DB", tool: "search_records", input: {}, outcome: "answered", text: "", looked: [{ place: "records", found: 1 }, { place: "meetings", found: 0 }] }] })).not.toContain("Nothing that matches");
  });
});

it("takes only the wide calls that are exactly as described", () => {
  const read = (value: object) => parseHomeReadCall(JSON.stringify(value));
  expect(read({ tool: "search_everything", queries: [" a ", "b"], since: "2026-12-22" })).toEqual({ tool: "search_everything", queries: ["a", "b"], since: "2026-12-22" });
  expect(read({ tool: "read_record", source: "R12", line: 4 })).toEqual({ tool: "read_record", source: "R12", line: 4 });
  for (const wrong of [{ queries: [] }, {}, { queries: ["a", "b", "c", "d"] }, { queries: "a" }, { queries: ["a"], path: "/etc" }, { queries: ["a\nb"] }, { queries: ["a"], since: "2026-02-30" }, { queries: ["a"], since: "2026-12-22", until: "2026-12-21" }]) expect(read({ tool: "search_everything", ...wrong })).toBeNull();
  for (const wrong of [{ source: "R0" }, { source: "R13" }, { source: "M1" }, { source: "R1", line: 0 }, { source: "R1", line: "4" }, { source: "R1", id: "x" }]) expect(read({ tool: "read_record", ...wrong })).toBeNull();
  expect(read({ tool: "search_records", query: " dentist ", state: "open" })).toEqual({ tool: "search_records", query: "dentist", filters: { type: "task", app: undefined, since: undefined, until: undefined, meeting: undefined, state: "open" } });
  expect(read({ tool: "search_records", query: "", state: "finished" })).toEqual({ tool: "search_records", query: "", filters: { type: "task", app: undefined, since: undefined, until: undefined, meeting: undefined, state: "finished" } });
  expect(read({ tool: "search_records", query: "dentist", type: "event", state: "open" })).toMatchObject({ filters: { type: "event", state: "open" } });
  for (const wrong of [{ state: "done" }, { state: "open", path: "/x" }, { query: "a", state: "all" }]) expect(read({ tool: "search_records", ...wrong })).toBeNull();
});

it("says the day of the computer, the time and its zone, and the days that a question means", () => {
  const named = ' A time named for a place is read on its clock; an unknown or ambiguous zone is not guessed: use the computer\'s clock and say so.';
  expect(questionFacts("hello", new Date("2026-01-04T09:30:00.000Z"), "Asia/Seoul")).toBe("On the user's computer: Sunday, 2026-01-04, 18:30 (Asia/Seoul)." + named);
  expect(questionFacts("hello", new Date("2027-07-05T13:00:00.000Z"), "Europe/Berlin")).toBe("On the user's computer: Monday, 2027-07-05, 15:00 (Europe/Berlin)." + named);
  expect(questionFacts("hello", new Date("2027-01-05T14:00:00.000Z"), "Europe/Berlin")).toBe("On the user's computer: Tuesday, 2027-01-05, 15:00 (Europe/Berlin)." + named);
  expect(questionFacts("昨日と先週", new Date(2026, 0, 4))).toContain('"昨日" is 2026-01-03, and "先週" is 2025-12-22 to 2025-12-28.');
});
