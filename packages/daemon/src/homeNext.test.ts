import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Conversations, HOME_WIDGET_TEXTS, programsAtOnce, updateSettings } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { homeConversation } from "./homeConversation.js";
import { HomeDesk, until } from "./homeTurns.testProgram.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });
let desk: HomeDesk;
beforeEach(() => { desk = new HomeDesk(); vi.stubEnv("PATH", desk.env.PATH); vi.stubEnv("OLLAMA_HOST", desk.env.OLLAMA_HOST); });
afterEach(async () => { await desk.close(); vi.unstubAllEnvs(); });

/** With room for one answer, so that what is sent during it waits. */
async function open() {
  await desk.open();
  homeConversation(desk.ctx!).store.most = 1;
}
const SLOW = { when: "open tasks", say: ["You have ", "three."], holdAt: 1 };
const written = (text: string, message = "") => until(async () => { const { active } = await desk.state(); return active?.partial === text && active.message.includes(message) && active; });
const idle = () => until(async () => { const state = await desk.state(); return !state.active && !state.next && state; });
const turns = async () => (await desk.state()).turns.map(({ message, reply, unfinished }) => [message, reply, ...(unfinished ? [unfinished] : [])]);
/** Asks one that is slow, and waits until its first words are there. */
async function slow(message = "List my open tasks", more: Parameters<HomeDesk["ask"]>[1] = {}) {
  const { reply } = await desk.ask(message, more);
  return { reply, id: (await written("You have ", message)).id };
}
/** Slow ones until there is no room for another answer, and the last of them. */
async function full() {
  let last: Awaited<ReturnType<typeof slow>> | undefined;
  for (let number = 1; number <= programsAtOnce(); number++) last = await slow(`List my open tasks ${number}`);
  return last!;
}
async function next(message: string, more: Parameters<HomeDesk["ask"]>[1] = {}): Promise<string> {
  const { status, data } = await (await desk.ask(message, more)).reply;
  expect(status, JSON.stringify(data)).toBe(202);
  return data.next.id as string;
}

describe("a message that is sent during an answer", () => {
  it("waits to preview a local card until its own turn, without asking a model to join it", async () => {
    await open();
    desk.play([SLOW]);
    const { reply } = await slow(), request = "Show usage by model on my dashboard";
    await next(request);
    expect((await desk.state()).active?.message).toBe("List my open tasks");
    desk.go();
    expect((await reply).data.reply).toBe("You have three.");
    await idle();
    expect(await turns()).toEqual([["List my open tasks", "You have three."], [request, HOME_WIDGET_TEXTS.proposed]]);
    expect(desk.judged()).toEqual([]);
    expect(desk.asked()).toEqual(["List my open tasks"]);
  });

  it("is there at once and is answered in its order, without another press", async () => {
    await open();
    desk.play([SLOW]);
    const { reply } = await slow(), id = await next("What is a heron?"), later = await next("And a stork?", { effort: "high" });
    const { next: waiting, draft, active } = await desk.state();
    expect(waiting).toEqual([
      { id, message: "What is a heron?", onDevice: false, modelId: "claude", files: [], createdAt: expect.any(String), revision: 1, state: "waiting", waitsFor: "room" },
      { id: later, message: "And a stork?", onDevice: false, modelId: "claude", effort: "high", files: [], createdAt: expect.any(String), revision: 1, state: "waiting", waitsFor: "room" },
    ]);
    expect(draft.value).toBe("");
    expect(active?.message).toBe("List my open tasks");
    desk.go();
    expect((await reply).data.reply).toBe("You have three.");
    await idle();
    expect(await turns()).toEqual([["List my open tasks", "You have three."], ["What is a heron?", "Fine."], ["And a stork?", "Fine."]]);
    expect(desk.asked()).toEqual(["List my open tasks", "What is a heron?", "And a stork?"]);
    // The second one knows what was said before it.
    expect(desk.runs()[1]!.input).toContain("You have three.");
  });

  it("reaches the running answer when the model says that it adds to it", async () => {
    await open();
    desk.play([{ when: "this week", say: ["One this week."], addsTo: 1 }, SLOW]);
    const { reply, id } = await slow(), added = await next("Only the ones from this week");
    expect(added).not.toBe(id);
    expect((await reply).data.reply).toBe("One this week.");
    expect(await turns()).toEqual([["List my open tasks\n\nOnly the ones from this week", "One this week."]]);
    expect((await desk.state()).next).toBeUndefined();
    expect(desk.judged()).toEqual([{ earlier: [{ number: 1, message: "List my open tasks" }], last: "Only the ones from this week" }]);
    expect(desk.asked()).toEqual(["List my open tasks", "List my open tasks\n\nOnly the ones from this week"]);
  });

  it("shows what was added under the running message, and stops both together", async () => {
    await open();
    desk.play([{ when: "this week", say: ["One ", "this week."], holdAt: 1, addsTo: 1 }, SLOW]);
    const { reply, id } = await slow(), added = await next("Only the ones from this week"), active = await written("One ");
    expect(active).toMatchObject({ id, message: "List my open tasks", additions: [{ id: added, message: "Only the ones from this week" }] });
    for (const [method, route, body] of [["PUT", "", { message: "x", expectedRevision: 1 }], ["DELETE", ""], ["POST", "/send", {}]] as const) expect((await desk.send(method, `/api/home/next/${added}${route}`, body)).status).toBe(409);
    await desk.send("POST", "/api/home/cancel", { id });
    await reply;
    expect((await desk.state()).active).toMatchObject({ phase: "interrupted", partial: "One " });
    desk.go();
    await (await desk.ask("Something else")).reply;
    expect(await turns()).toEqual([["List my open tasks\n\nOnly the ones from this week", "One ", "stopped"], ["Something else", "Fine."]]);
  });

  it("goes along with a message that waits itself", async () => {
    await open();
    desk.play([{ when: "Not the grey", addsTo: 2 }, SLOW]);
    const { reply } = await slow();
    await next("Which herons are there?");
    await next("Not the grey ones");
    await until(() => desk.judged().length === 2);
    await until(() => homeConversation(desk.ctx!).store.next.list()[1]?.addsTo);
    desk.go();
    await reply;
    await idle();
    expect(await turns()).toEqual([["List my open tasks", "You have three."], ["Which herons are there?\n\nNot the grey ones", "Fine."]]);
  });

  it("is changed or taken back before it goes out, and its old words are never sent", async () => {
    await open();
    desk.play([SLOW]);
    const { reply } = await slow(), first = await next("Old words"), second = await next("Not this");
    expect((await desk.send("PUT", `/api/home/next/${first}`, { message: "New words", expectedRevision: 7 })).status).toBe(409);
    expect((await desk.send("PUT", `/api/home/next/${first}`, { message: "New words", expectedRevision: 1 })).data.next).toMatchObject({ message: "New words", revision: 2 });
    expect((await desk.send("PUT", `/api/home/next/${first}`, { message: "Other window", expectedRevision: 1 })).status).toBe(409);
    expect((await desk.send("DELETE", `/api/home/next/${second}`)).data).toMatchObject({ id: second, message: "Not this", files: [] });
    desk.go();
    await reply;
    await idle();
    expect(await turns()).toEqual([["List my open tasks", "You have three."], ["New words", "Fine."]]);
    expect(desk.asked()).toEqual(["List my open tasks", "New words"]);
  });

  it("gives edited words a new moment, so that what they say about tomorrow counts from when they were written", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-28T09:00:00Z") });
    try {
      await open();
      desk.play([SLOW]);
      const { reply } = await slow(), id = await next("Old words");
      vi.setSystemTime(new Date("2026-12-31T09:00:00Z"));
      const changed = (await desk.send("PUT", `/api/home/next/${id}`, { message: "What is due tomorrow?", expectedRevision: 1 })).data.next;
      expect(changed).toMatchObject({ message: "What is due tomorrow?", revision: 2, createdAt: "2026-12-31T09:00:00.000Z" });
      expect(homeConversation(desk.ctx!).store.next.get(id)).toMatchObject({ message: "What is due tomorrow?", createdAt: "2026-12-31T09:00:00.000Z" });
      desk.go();
      await reply;
      await idle();
      const run = desk.runs().find(({ asked }) => asked.includes("What is due tomorrow?"))!;
      expect(run.system).toContain('"tomorrow" is 2027-01-01');
    } finally { vi.useRealTimers(); }
  });

  it("goes on when the user stops the one before it, which keeps its place and what there was of it", async () => {
    await open();
    desk.play([SLOW]);
    const { reply, id } = await slow();
    await next("What is a heron?");
    await desk.send("POST", "/api/home/cancel", { id });
    await reply;
    await idle();
    expect(await turns()).toEqual([["List my open tasks", "You have ", "stopped"], ["What is a heron?", "Fine."]]);
    expect(desk.asked()).toEqual(["List my open tasks", "What is a heron?"]);
  });

  it("is held with the reason when the one that it belongs to got no answer, and goes when the user says so", async () => {
    await open();
    desk.play([{ when: "this week", addsTo: 1 }, { ...SLOW, error: "Overloaded" }]);
    const { reply, id: first } = await slow();
    // It cannot be asked again any more, so what belongs to it goes out after it.
    homeConversation(desk.ctx!).attempts.get(first)!.live.acts();
    const id = await next("Only the ones from this week"), other = await next("What is a heron?");
    await until(() => desk.judged().length === 2);
    desk.go();
    expect((await reply).status).toBe(502);
    // What has nothing to do with it goes on.
    await until(async () => (await turns()).length);
    const { next: held, active, beside } = await desk.state();
    expect(held).toMatchObject([{ id, state: "held", reason: { key: "The message before it got no answer, so Solum did not send this one by itself." } }]);
    expect([active, beside]).toMatchObject([undefined, [{ phase: "interrupted", message: "List my open tasks" }]]);
    expect((await desk.send("POST", `/api/home/next/${id}/send`, {})).status).toBe(200);
    await idle();
    expect(await turns()).toEqual([["What is a heron?", "Fine."], ["Only the ones from this week", "Fine."]]);
    // Nothing of what the user wrote is lost.
    await (await desk.ask("And now?")).reply;
    expect(await turns()).toEqual([["What is a heron?", "Fine."], ["Only the ones from this week", "Fine."], ["List my open tasks", "", "interrupted"], ["And now?", "Fine."]]);
    expect(other).not.toBe(id);
  });

  it("waits again with the reason when it went out by itself and failed, and is not repeated", async () => {
    await open();
    desk.play([SLOW, { when: "heron", error: "Overloaded" }]);
    const { reply } = await slow(), id = await next("What is a heron?");
    await next("And a stork?");
    desk.go();
    await reply;
    const held = await until(async () => { const state = await desk.state(); return !state.active && state.next?.length === 1 && state.next; });
    expect(held).toMatchObject([{ id, message: "What is a heron?", revision: 2, state: "held" }]);
    expect(JSON.stringify(held[0]!.reason)).toContain("Overloaded");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(desk.asked()).toEqual(["List my open tasks", "What is a heron?", "And a stork?"]);
    expect(await turns()).toEqual([["List my open tasks", "You have three."], ["And a stork?", "Fine."]]);
  });

  it("is sent once by two windows, and both see the same order", async () => {
    await open();
    desk.play([SLOW]);
    const { reply } = await slow(), { draft } = await desk.state();
    const saved = (await desk.send("PATCH", "/api/home/draft", { value: "What is a heron?", onDevice: false, modelId: "claude", attachmentIds: [], expectedRevision: draft.revision })).data.draft;
    const ask = () => desk.send("POST", "/api/home/ask", { message: "What is a heron?", modelId: "claude", onDevice: false, attachmentIds: [], expectedRevision: saved.revision });
    expect((await Promise.all([ask(), ask()])).map(({ status }) => status).sort()).toEqual([202, 409]);
    const [one, other] = await Promise.all([desk.state(), desk.state()]);
    expect(one.next).toEqual(other.next);
    const { id } = one.next![0]!;
    desk.go();
    await reply;
    await Promise.all([desk.send("POST", `/api/home/next/${id}/send`, {}), desk.send("POST", `/api/home/next/${id}/send`, {})]);
    await idle();
    expect(desk.asked()).toEqual(["List my open tasks", "What is a heron?"]);
  });

  it("is never put together with one that goes elsewhere, and nobody is even asked about it", async () => {
    await open();
    desk.play([{ when: "this week", addsTo: 1 }, SLOW]);
    const { reply } = await slow();
    await next("PRIVATE only the ones from this week", { onDevice: true, modelId: "solum-local" });
    await next("Another only this week", { modelId: "claude" });
    // The one that goes the same way reaches the running answer, past the one that stays here.
    await until(async () => (await desk.state()).turns.length);
    desk.go();
    await reply;
    await idle();
    expect(JSON.stringify([desk.runs(), desk.judged()])).not.toContain("PRIVATE");
    expect(await turns()).toEqual([["List my open tasks\n\nAnother only this week", expect.any(String)], ["PRIVATE only the ones from this week", expect.any(String)]]);
    expect((await desk.state()).turns.map(({ onDevice }) => onDevice)).toEqual([false, true]);
  });

  it("stays out of a request to a service also when the one before it stays here", async () => {
    await open();
    // Something that stays here, and is running.
    const { store } = homeConversation(desk.ctx!);
    await desk.state();
    const draft = store.saveDraft("PRIVATE first", true, [], store.draft().revision, { modelId: "solum-local" }), claimed = store.claim("PRIVATE first", true, [], draft.revision, "solum-local", "solum-local");
    const attempt = homeConversation(desk.ctx!).begin(claimed.id, JSON.stringify([true, "solum-local", undefined, undefined, undefined, undefined]));
    await next("What is a heron?");
    expect(desk.judged()).toEqual([]);
    homeConversation(desk.ctx!).end(attempt, true);
    await idle();
    expect(desk.runs()).toHaveLength(1);
    expect(desk.runs()[0]!.input).not.toContain("PRIVATE");
  });

  it("is held when its settings no longer hold: privacy, the model, a file", async () => {
    await open();
    // The first change is one that the running message does not survive either.
    const { db } = desk.ctx!, file = db.addAttachment({ name: "herons.txt", mimeType: "text/plain", bytes: Buffer.from("Grey.") });
    for (const [change, reason, more] of [
      [() => updateSettings(db, { privacy: { homeWebSearch: false } }), "Your privacy settings have changed", {}],
      [() => updateSettings(db, { privacy: { privateMode: true } }), "Your privacy settings have changed", {}],
      [() => db.sqlite.exec("UPDATE home_next SET chosen = 'codex'"), "Another model would get this now", {}],
      [() => db.sqlite.prepare("DELETE FROM attachments WHERE id = ?").run(file.id), "A file of this message cannot be read", { attachmentIds: [file.id] }],
    ] as const) {
      desk.play([SLOW]);
      desk.hold();
      const before = desk.runs().length, { reply } = await slow(), id = await next("What is a heron?", { ...more, attachmentIds: [...("attachmentIds" in more ? more.attachmentIds : [])] });
      change();
      desk.go();
      await reply;
      const held = await until(async () => { const { next } = await desk.state(); return next?.[0]?.state === "held" && next[0]; });
      expect(JSON.stringify(held.reason)).toContain(reason);
      expect(desk.runs().slice(before).filter(({ asked }) => asked.includes("heron"))).toEqual([]);
      expect((await desk.send("DELETE", `/api/home/next/${id}`)).data.message).toBe("What is a heron?");
      if ((await desk.state()).active) await (await desk.ask("List my open tasks")).reply;
    }
  });

  it("does not repeat a turn whose program can have done something", async () => {
    await open();
    desk.play([{ when: "this week", addsTo: 1 }, SLOW]);
    const { reply, id } = await slow();
    homeConversation(desk.ctx!).attempts.get(id)!.live.acts();
    await next("Only the ones from this week");
    await until(() => homeConversation(desk.ctx!).store.next.list()[0]?.addsTo);
    desk.go();
    await reply;
    await idle();
    expect(desk.asked()).toEqual(["List my open tasks", "Only the ones from this week"]);
    expect(await turns()).toEqual([["List my open tasks", "You have three."], ["Only the ones from this week", "Fine."]]);
  });

  it("waits for the end of an incognito session, and then for the user", async () => {
    await open();
    desk.play([SLOW]);
    const { reply } = await slow();
    await next("What is a heron?");
    await desk.send("PUT", "/api/incognito", { reads: true });
    await reply;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(desk.asked()).toEqual(["List my open tasks"]);
    const { data } = await desk.send("GET", "/api/incognito");
    await desk.send("DELETE", "/api/incognito", { mark: data.incognito.mark });
    expect((await desk.state()).next).toMatchObject([{ state: "held", reason: { key: "Solum was incognito meanwhile, so it does not send this by itself." } }]);
  });

  it("is still there after solumd was killed, and goes out once", async () => {
    desk.play([SLOW]);
    await desk.start();
    await full();
    const before = desk.asked(), id = await next("What is a heron?");
    await desk.kill();
    desk.go();
    await desk.start();
    const { next: held, active, beside } = await desk.state();
    expect(held).toMatchObject([{ id, message: "What is a heron?", state: "held", reason: { key: "Solum was closed before this went out, so it does not send it by itself." } }]);
    expect([...beside ?? [], active]).toMatchObject(before.map((message) => ({ phase: "interrupted", message })));
    expect(desk.asked()).toEqual(before);
    await Promise.all([1, 2, 3].map(() => desk.send("POST", `/api/home/next/${id}/send`, {})));
    await idle();
    expect(desk.asked()).toEqual([...before, "What is a heron?"]);
    expect((await turns()).at(-1)).toEqual(["What is a heron?", "Fine."]);
  });

  // The system gives the number of a program that has ended to another one.
  it.each([["while it is answered", false], ["and its number belongs to another program by then", true]])("is not sent again when solumd is killed %s", async (_when, reused) => {
    await desk.start();
    desk.play([SLOW, { when: "heron", say: ["Herons ", "are grey."], holdAt: 1 }]);
    const { id } = await full(), before = desk.asked(), waiting = await next("What is a heron?");
    await desk.send("POST", "/api/home/cancel", { id });
    expect((await written("Herons ")).id).toBe(waiting);
    await desk.kill();
    if (reused) {
      const db = new DatabaseSync(path.join(desk.workspace, "solum.db"));
      for (const table of ["home_conversation", "home_aside"]) db.prepare(`UPDATE ${table} SET active_owner = ?`).run(process.pid);
      db.close();
    }
    desk.go();
    await desk.start();
    const { next: left, active } = await desk.state();
    expect(left).toBeUndefined();
    expect(active).toMatchObject({ id: waiting, phase: "interrupted", message: "What is a heron?" });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(desk.asked()).toEqual([...before, "What is a heron?"]);
  });
});

it("keeps the files of a message that waits, and gives them back with it", async () => {
  await open();
  const { db } = desk.ctx!, file = db.addAttachment({ name: "herons.txt", mimeType: "text/plain", bytes: Buffer.from("Grey herons.") });
  desk.play([SLOW]);
  const { reply } = await slow(), id = await next("What is in it?", { attachmentIds: [file.id] });
  // Another chat had the same file, and goes.
  const chats = new Conversations(db), other = chats.add(undefined, { message: "Old", reply: "Old", modelUsed: "claude", onDevice: false, context: [], files: [{ id: file.id, name: file.name }] })!;
  chats.delete(other.id);
  expect(db.listAttachments().map((item) => item.id)).toContain(file.id);
  desk.go();
  await reply;
  await idle();
  expect((await desk.state()).turns.at(-1)).toMatchObject({ message: "What is in it?", files: [{ id: file.id, name: "herons.txt" }] });
  expect(desk.runs().at(-1)!.input).toContain("Grey herons.");
  expect((await desk.send("DELETE", `/api/home/next/${id}`)).status).toBe(409);
});

it("clears what waits with the conversation, and says how many there are", async () => {
  await open();
  desk.play([SLOW, { when: "heron", error: "Overloaded" }]);
  const { reply } = await slow();
  await next("What is a heron?");
  desk.go();
  await reply;
  await until(async () => (await desk.state()).next?.[0]?.state === "held");
  const { data } = await desk.send("POST", "/api/home/reset", {});
  expect(data.queued).toBe(1);
  expect((await desk.send("POST", "/api/home/reset", { confirmToken: data.token })).data.state.next).toBeUndefined();
});
