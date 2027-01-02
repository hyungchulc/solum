import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDefaultDashboardLayout, HOME_WIDGET_TEXTS, placeDashboardCards, SentLog, setDashboardCardHidden, updateSettings, UsageLog, withWidgetCards, type ToolStep, type WidgetSpec } from "@solum/core";
import { runnable } from "../../../scripts/testing/stand-in.mjs";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let dir: string, ctx: SolumContext, server: http.Server;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-home-widgets-")); vi.stubEnv("PATH", dir); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0, finishRestore: true }); server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterEach(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); ctx.db.close(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, { method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
/** A stand-in for the model. It says these one after another, and keeps what it was asked. */
function model(...replies: unknown[]) {
  const asked = join(dir, "asked.json"); writeFileSync(asked, "[]");
  runnable(join(dir, "claude"), `#!${process.execPath}
const fs = require("node:fs"), asked = JSON.parse(fs.readFileSync(${JSON.stringify(asked)}, "utf8"));
fs.writeFileSync(${JSON.stringify(join(dir, "system"))} + asked.length, fs.readFileSync(process.argv[process.argv.indexOf("--system-prompt-file") + 1], "utf8"));
asked.push(fs.readFileSync(0, "utf8")); fs.writeFileSync(${JSON.stringify(asked)}, JSON.stringify(asked));
console.log(JSON.stringify({ type: "result", result: ${JSON.stringify(replies.map((reply) => JSON.stringify(reply)))}[asked.length - 1] ?? "too many" }));`);
  return () => JSON.parse(readFileSync(asked, "utf8")) as string[];
}
async function say(message: string, more: { widget?: string; modelId?: string; onDevice?: boolean } = {}) {
  const { data: { draft } } = await call("GET", "/api/home/conversation"), modelId = more.modelId ?? "claude", onDevice = more.onDevice ?? false;
  const saved = await call("PATCH", "/api/home/draft", { value: message, modelId, onDevice, attachmentIds: [], expectedRevision: draft.revision });
  return call("POST", "/api/home/ask", { message, modelId, onDevice, attachmentIds: [], expectedRevision: saved.data.draft.revision, ...(more.widget && { widget: more.widget }) });
}
const CONSIDER = { tool: "consider_widget" };
const bills = (more: object = {}): WidgetSpec => ({ version: 1, title: "Bills", size: "medium", parts: [{ kind: "check_list", query: { types: ["task"], tags: ["bills"], limit: 5, ...more } }] });
const plan = (widget: object, tool = "plan_widget") => ({ tool, widget }), change = (widget: object) => plan(widget, "change_widget");
const proposalIn = (data: { tools?: ToolStep[] }) => data.tools?.find(({ widgetProposal }) => widgetProposal)?.widgetProposal;
const add = (title: string, more: object = {}) => ctx.db.createRecord({ type: "task", title, status: "todo", provenance: "user_direct", ...more }).id;
const widgets = async () => (await call("GET", "/api/widgets")).data.widgets;

describe("asking for a card", () => {
  const local = { modelId: "solum-local", onDevice: true };
  const request = "이번 주 모델별 사용량 카드 만들어 줘";
  const look = (widget: WidgetSpec, about: string) => call("POST", "/api/widgets/look", { widget, about });
  const save = (layout: unknown) => call("PUT", "/api/layouts/dashboard", layout);
  const restore = (card: string, body: object) => call("PUT", "/api/layouts/dashboard?show=" + encodeURIComponent(card), body);
  function log() {
    new UsageLog(ctx.db).record({ at: new Date().toISOString(), model: "SECRET_MODEL", task: "SECRET_TASK", reason: "SECRET_REASON",
      status: "ok", usageSource: "measured", inputTokens: 20, cachedInputTokens: 8, outputTokens: 4, durationMs: 100 });
  }
  it("plans locally, reads only on preview and reuses a renamed card after an intervening layout edit", async () => {
    log();
    const { status, data } = await say(request, local);
    expect([status, data.modelUsed, data.reply]).toEqual([200, "solum-local", HOME_WIDGET_TEXTS.proposed]);
    const proposal = proposalIn(data)!;
    expect(proposal.widget.parts).toEqual([{ kind: "usage", period: "this_week", groupBy: "model" }]);
    expect(JSON.stringify(data)).not.toContain("SECRET");
    const preview = (await look(proposal.widget, proposal.id)).data;
    expect(preview.values.parts[0].rows).toMatchObject([{ label: "SECRET_MODEL", calls: 1, tokens: 24 }]);
    expect(JSON.stringify(preview)).not.toMatch(/SECRET_TASK|SECRET_REASON/);
    expect(await widgets()).toEqual([]);
    const made = (await call("POST", "/api/widgets", { ...proposal, chat: true, widget: { ...proposal.widget, title: "Mine", size: "small" } })).data;
    const layout = withWidgetCards(createDefaultDashboardLayout(), [made.id]);
    const card = layout.cards.find(item => item.widgetId === made.id)!;
    const hidden = setDashboardCardHidden(layout, card.id, true);
    expect((await save(hidden)).status).toBe(200);
    const second = proposalIn((await say("Show this week’s usage by model on my dashboard", local)).data)!;
    const match = (await look(second.widget, second.id)).data.match;
    expect(match).toMatchObject({ saved: { id: made.id, widget: { title: "Mine" } }, card: { id: card.id, hidden: true } });
    expect((await call("POST", "/api/widgets", { ...second, chat: true })).status).toBe(409);
    const changed = placeDashboardCards(hidden, hidden.cards.map(({ id }, at) => ({ id, x: at % 2 / 2, width: 0.31, height: 120 + at })));
    changed.narrowOrder = changed.cards.map(item => item.id).reverse();
    await save(changed);
    const body = { widget: second.widget, widgetId: made.id, seen: made.updatedAt };
    expect((await restore(card.id, { ...body, seen: "old" })).status).toBe(409);
    expect((await restore(card.id, { ...body, widget: bills() })).status).toBe(409);
    expect((await restore(card.id, body)).data.layout).toEqual(setDashboardCardHidden(changed, card.id, false));
    expect(await widgets()).toHaveLength(1);
    expect(new SentLog(ctx.db).list({}).entries).toEqual([]);
  });

  it("finds built-in Usage, distinguishes an empty week and unsupported data, and never calls the selected provider", async () => {
    const asked = model({ answer: "not expected" });
    const proposal = proposalIn((await say("I want to see Usage on my dashboard")).data)!;
    const { match, values } = (await look(proposal.widget, proposal.id)).data;
    expect(match).toMatchObject({ card: { kind: "usage" } });
    expect(values.parts[0]).toMatchObject({ total: { calls: 0 }, rows: [] });
    expect((await call("POST", "/api/widgets", { ...proposal, chat: true })).status).toBe(409);
    await save(setDashboardCardHidden(createDefaultDashboardLayout(), match.card.id, true));
    expect((await look(proposal.widget, proposal.id)).data.match.card.hidden).toBe(true);
    const shown = await restore(match.card.id, { widget: proposal.widget });
    expect(shown.data.layout).toEqual(createDefaultDashboardLayout());
    expect((await say("Make me a weather card")).data.reply).toBe(HOME_WIDGET_TEXTS.noData);
    expect(proposalIn((await say("기한이 지난 할 일 카드 만들어 줘")).data)?.widget.parts[0]?.kind).toBe("check_list");
    expect(asked()).toEqual([]);
    expect(await widgets()).toEqual([]);
    await save(setDashboardCardHidden(createDefaultDashboardLayout(), match.card.id, true));
    await call("PUT", "/api/incognito", {});
    expect((await restore(match.card.id, { widget: proposal.widget })).status).toBe(409);
    expect((await call("GET", "/api/layouts/dashboard")).data.layout.cards.find((card: { id: string }) => card.id === match.card.id)?.hidden).toBe(true);
  });

  it("lets a model describe a mixed card but never gives it usage rows or values", async () => {
    log();
    const mixed = { ...bills(), parts: [...bills().parts, { kind: "usage", period: "this_month", groupBy: "day" }] };
    const asked = model(CONSIDER, plan(mixed));
    const proposal = proposalIn((await say("A widget with my bills and daily usage this month")).data)!;
    expect(proposal.widget).toEqual(mixed);
    const instructions = readFileSync(join(dir, "system1"), "utf8");
    expect(instructions).toContain("last_7_days");
    expect(instructions + asked().join()).not.toContain("SECRET");
    expect((await look(proposal.widget, proposal.id)).data.values.parts[1].total.calls).toBeGreaterThan(0);
    expect(JSON.stringify((await call("GET", "/api/home/conversation")).data)).not.toContain("SECRET");
  });
});

describe("a widget from the chat", () => {
  it("is proposed from the message alone, and saved only by the yes", async () => {
    add("SECRET BILL", { tags: ["bills"] });
    const asked = model(CONSIDER, plan(bills()));
    const { status, data } = await say("Make me a widget with my bills that I can check off");
    expect([status, data.reply]).toEqual([200, HOME_WIDGET_TEXTS.proposed]);
    const proposal = proposalIn(data)!;
    expect(proposal).toEqual({ id: expect.any(String), widget: bills(), wish: "Make me a widget with my bills that I can check off" });
    expect(await widgets()).toEqual([]);
    expect((await call("GET", "/api/bootstrap")).data.dashboards.map(({ title }: { title: string }) => title)).not.toContain("Bills");
    // The model that wrote it got the wish and the day, and nothing of what the widget shows.
    expect(asked()).toHaveLength(2);
    expect(JSON.parse(asked()[0]!).capabilities.makeWidget).toBe(true);
    expect(asked()[1]).toContain('"message":"Make me a widget with my bills that I can check off"');
    expect(asked().join()).not.toContain("SECRET BILL");
    expect(new SentLog(ctx.db).list({}).entries[0]!.parts).toEqual([{ kind: "message" }, { kind: "tool_list", names: ["plan_widget"] }]);

    const look = await call("POST", "/api/widgets/look", { widget: proposal.widget });
    expect(look.data.values.parts[0].records).toMatchObject([{ title: "SECRET BILL", check: true }]);
    expect(await widgets()).toEqual([]);
    const made = await call("POST", "/api/widgets", { id: proposal.id, widget: proposal.widget, wish: proposal.wish, chat: true });
    expect([made.status, made.data]).toMatchObject([200, { id: proposal.id, wish: proposal.wish, widget: bills() }]);
    expect(await widgets()).toEqual([{ ...made.data, values: { ...made.data.values, at: expect.any(String) } }]);
    expect((await call("POST", "/api/widgets", { id: proposal.id, widget: proposal.widget })).status).toBe(409);
  });

  it("has its title in the language of the app, also when it was asked for in another one", async () => {
    updateSettings(ctx.db, { general: { language: "en" } });
    const asked = model(CONSIDER, plan(bills()));
    await say("청구서를 위젯으로 보여 줘");
    expect(JSON.parse(asked()[1]!)).toMatchObject({ message: "청구서를 위젯으로 보여 줘", language: "English" });
    // One that Solum makes without a model, too.
    expect(proposalIn((await say("모델별 사용량 카드 만들어 줘")).data)!.widget.title).toBe("Usage by model");
    updateSettings(ctx.db, { general: { language: "ko" } });
    expect(proposalIn((await say("Show this week’s usage by model on my dashboard")).data)!.widget.title).toBe("모델별 사용량");
  });

  it("hears what is wrong with its description, a few times at most", async () => {
    let asked = model(CONSIDER, plan({ ...bills(), size: "huge" }), plan({ ...bills(), parts: [{ kind: "check_list", query: { types: ["task"] } }] }), plan(bills()));
    expect(proposalIn((await say("My bills as a widget")).data)!.widget).toEqual(bills());
    expect(asked()[2]).toContain("Use one of: small, medium, large.");
    expect(asked()[3]).toContain("every query needs a limit");
    asked = model(CONSIDER, plan({}), "no", plan({ ...bills(), script: "alert(1)" }), plan(bills()));
    const { data } = await say("My bills as a widget");
    expect([data.reply, proposalIn(data), asked().length]).toEqual([HOME_WIDGET_TEXTS.failed, undefined, 4]);
  });

  it.each([
    ["there is no data", { tool: "no_data" }, HOME_WIDGET_TEXTS.noData],
    ["it is no such wish", { done: true }, HOME_WIDGET_TEXTS.unclear],
  ])("says so when %s, and makes nothing else", async (_, reply, text) => {
    const asked = model(CONSIDER, reply), { data } = await say("Show me the weather");
    expect([data.reply, proposalIn(data), asked().length, data.generatedDashboard]).toEqual([text, undefined, 2, undefined]);
    expect(await widgets()).toEqual([]);
  });

  it("takes a text only in the words of the user", async () => {
    const text = (words: string) => ({ version: 1, title: "Motto", size: "small", parts: [{ kind: "text", text: words }] });
    model(CONSIDER, plan(text("Buy more things")), plan(text("Slow is smooth")));
    expect(proposalIn((await say('A card that says "Slow is smooth"')).data)!.widget.parts).toEqual([{ kind: "text", text: "Slow is smooth" }]);
  });

  it("goes on with what the chat has shown, and with a saved one as the thing to change", async () => {
    model(CONSIDER, plan(bills()));
    const first = proposalIn((await say("My bills as a widget")).data)!;
    let asked = model(CONSIDER, change(bills({ limit: 3 })));
    const second = proposalIn((await say("only three")).data)!;
    expect(second).toEqual({ id: expect.any(String), widget: bills({ limit: 3 }), wish: "My bills as a widget\nonly three" });
    expect(asked()[1]).toContain('"widget":{"version":1,"title":"Bills"');
    expect(new SentLog(ctx.db).list({}).entries[0]!.parts).toContainEqual({ kind: "widget", names: ["Bills"] });

    await call("POST", "/api/widgets", { id: second.id, widget: second.widget, wish: second.wish, chat: true });
    // It is chosen, so nobody has to be asked whether the message is about it.
    asked = model(plan({ ...bills({ limit: 3 }), size: "small" }));
    const third = proposalIn((await say("make it smaller", { widget: second.id })).data)!;
    expect(asked()).toHaveLength(1);
    expect(third).toMatchObject({ widget: { size: "small" }, wish: "My bills as a widget\nonly three\nmake it smaller", of: { id: second.id, before: bills({ limit: 3 }), wish: second.wish } });
    expect((await widgets())[0].widget.size).toBe("medium");
    // Another wish right after it is a widget of its own, and takes the place of none.
    model(CONSIDER, plan({ version: 1, title: "Clock", size: "small", parts: [{ kind: "clock" }] }));
    expect(proposalIn((await say("and a clock as another widget")).data)).toEqual({ id: expect.any(String), wish: "and a clock as another widget", widget: { version: 1, title: "Clock", size: "small", parts: [{ kind: "clock" }] } });
    model(CONSIDER, change({ version: 1, title: "Clock", size: "medium", parts: [{ kind: "clock" }] }));
    expect(proposalIn((await say("wider")).data)).toMatchObject({ wish: "and a clock as another widget\nwider", widget: { title: "Clock", size: "medium" } });
    // An earlier one of this chat, by its button.
    asked = model(plan({ ...bills(), size: "large" }));
    expect(proposalIn((await say("larger", { widget: first.id })).data)).not.toHaveProperty("of");
    const gone = await say("larger", { widget: "nothing" });
    expect([gone.status, gone.data.error]).toEqual([409, "This widget is not there any more."]);
  });

  it("keeps the words of a private message away from a model elsewhere", async () => {
    model(CONSIDER, plan(bills()));
    const { id } = proposalIn((await say("PRIVATE bills")).data)!;
    ctx.db.sqlite.prepare("UPDATE conversation_turns SET on_device = 1").run();
    const chosen = await say("smaller", { widget: id });
    expect([chosen.status, chosen.data.error]).toMatchObject([409, expect.stringContaining("stays on this computer")]);
    const asked = model(CONSIDER, { done: true });
    await say("smaller");
    expect(asked().join()).not.toContain("PRIVATE"); expect(asked()[1]).not.toContain('"widget":');
  });

  it("lets a model on this computer try, and says so when it cannot do it", async () => {
    let replies: unknown[] = [];
    const ollama = http.createServer((req, res) => {
      res.setHeader("Content-Type", "application/json");
      const name = "small:latest", answer = req.url === "/api/tags" ? { models: [{ name, model: name }] } : req.url === "/api/ps" ? { models: [{ name, context_length: 8192 }] } : req.url === "/api/chat" ? { message: { content: JSON.stringify(replies.shift() ?? { answer: "more than was expected" }) } } : {};
      req.resume().on("end", () => res.end(JSON.stringify(answer)));
    });
    await new Promise<void>((resolve) => ollama.listen(0, "127.0.0.1", resolve));
    vi.stubEnv("OLLAMA_HOST", `127.0.0.1:${(ollama.address() as AddressInfo).port}`);
    runnable(join(dir, "ollama"), `#!${process.execPath}\nconsole.log("fixture");`);
    try {
      const here = { modelId: "ollama/small:latest", onDevice: true };
      replies = [CONSIDER, plan(bills())];
      expect(proposalIn((await say("My bills as a widget", here)).data)!.widget).toEqual(bills());
      replies = [CONSIDER, { answer: "Here is your widget!" }, plan({ kind: "list" }), { answer: "Done." }];
      const { data } = await say("My bills as a widget", here);
      expect([data.reply, proposalIn(data), replies.length]).toEqual([HOME_WIDGET_TEXTS.failed, undefined, 0]);
    } finally { ollama.closeAllConnections(); ollama.close(); }
  });

  it("says that no AI is there when none is", async () => {
    const { data } = await say("Make me a widget with my bills", { modelId: "solum-local" });
    expect([data.modelUsed, proposalIn(data)]).toEqual(["solum-local", undefined]);
    expect(data.reply).toMatch(/No AI is connected yet/);
  });

  it("is not kept in incognito, and nothing of the wish is", async () => {
    const { data: before } = await call("POST", "/api/widgets", { widget: bills() });
    const asked = model({ answer: "I can make none here." });
    await call("PUT", "/api/incognito", {});
    const { data } = await call("POST", "/api/chat", { message: "Make me a widget with my SECRETWISH", modelId: "claude", incognito: true });
    expect(proposalIn(data)).toBeUndefined();
    expect(asked()[0]).toContain("no dashboard, widget, task or note here");
    const added = await call("POST", "/api/widgets", { widget: bills(), wish: "SECRETWISH", chat: true });
    expect([added.status, added.data.error]).toEqual([409, "Solum keeps a widget in One DB, so it adds none from a chat in incognito."]);
    expect((await call("PUT", `/api/widgets/${before.id}`, { widget: { ...bills(), size: "small" }, wish: "SECRETWISH", seen: before.updatedAt, chat: true })).status).toBe(409);
    expect(await widgets()).toEqual([{ ...before, values: expect.any(Object) }]);
    ctx.db.sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    expect(readFileSync(ctx.db.dbPath).includes("SECRETWISH")).toBe(false);
  });
});

describe("a saved widget", () => {
  it("is changed as it was seen, with a yes to what is more, and comes back after it was removed", async () => {
    const { data: made } = await call("POST", "/api/widgets", { widget: bills(), wish: "bills" }), more = bills({ limit: 9 });
    const refused = await call("PUT", `/api/widgets/${made.id}`, { widget: more, seen: made.updatedAt });
    expect([refused.status, refused.data.adds]).toEqual([409, ["lines"]]);
    expect((await call("POST", "/api/widgets/look", { widget: more, before: made.widget })).data.adds).toEqual(["lines"]);
    const changed = await call("PUT", `/api/widgets/${made.id}`, { widget: more, seen: made.updatedAt, agreed: true });
    expect(changed.data).toMatchObject({ id: made.id, widget: more, wish: "bills" });
    expect((await call("PUT", `/api/widgets/${made.id}`, { widget: bills(), seen: made.updatedAt })).status).toBe(409);
    expect((await call("DELETE", `/api/widgets/${made.id}`, { seen: made.updatedAt })).status).toBe(409);
    const { data: { removed } } = await call("DELETE", `/api/widgets/${made.id}`, { seen: changed.data.updatedAt });
    expect(await widgets()).toEqual([]);
    expect((await call("POST", "/api/widgets", removed)).data).toMatchObject({ id: made.id, widget: more, wish: "bills", createdAt: made.createdAt });
    expect((await call("POST", "/api/widgets", { widget: { ...bills(), parts: [{ kind: "script" }] } })).status).toBe(400);
  });

  it("checks a task off like everywhere, with Undo, and only an open one", async () => {
    const id = add("Rent", { tags: ["bills"], status: "in_progress" }), note = add("A note", { type: "note" });
    await call("POST", "/api/widgets", { widget: bills() });
    const { data: { change } } = await call("POST", "/api/widgets/check", { id });
    expect(change).toEqual({ recordId: id, title: "Rent", receiptId: expect.any(String) });
    expect(ctx.db.getRecord(id)!.status).toBe("done");
    expect((await widgets())[0].values.parts[0]).toMatchObject({ total: 0, records: [] });
    expect((await call("GET", `/api/records/${id}/history`)).data.changes[0]).toMatchObject({ action: "edit", actor: "desktop_ui", receipt: { from: { by: "widget" }, state: "current" } });
    expect([(await call("POST", "/api/widgets/check", { id })).status, (await call("POST", "/api/widgets/check", { id: note })).status]).toEqual([409, 409]);
    expect((await call("POST", `/api/records/${id}/changes/${change.receiptId}/undo`, {})).data.state).toBe("undone");
    expect(ctx.db.getRecord(id)!.status).toBe("in_progress");
  });

  it("is not looked up while it is hidden, and goes on without a model", async () => {
    const { data: made } = await call("POST", "/api/widgets", { widget: bills() });
    expect((await call("GET", `/api/widgets?hidden=${made.id}`)).data.widgets[0]).not.toHaveProperty("values");
    expect((await widgets())[0].values).toMatchObject({ version: 1, title: "Bills", timeZone: expect.any(String), parts: [{ kind: "check_list", total: 0 }] });
  });
});
