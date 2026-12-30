import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Conversations } from "../db/conversations.js";
import { OneDb } from "../db/oneDb.js";
import { GENERATION_KEY } from "../db/workspaceKey.js";
import { beginIncognito, endIncognito } from "../incognito/session.js";
import { getSettings, resetSettings, updateSettings } from "../settings/settings.js";
import { ChatQueue, type AnswerQueued, type NewQueued } from "./chatQueue.js";
import { ModelError } from "./providers.js";
import type { Reach } from "./routing.js";
import { UsageLog } from "./usage.js";

let workspaceDir: string, db: OneDb, now: number, network: string, online: boolean, sent: string[];
/** Runs while a message is on its way. */
let during: ((signal: AbortSignal) => unknown) | undefined;
const go = new AbortController().signal;

beforeEach(() => {
  workspaceDir = mkdtempSync(join(tmpdir(), "solum-queue-"));
  db = new OneDb({ workspaceDir });
  now = Date.now(); network = "10.0.0.2"; online = true; sent = []; during = undefined;
  updateSettings(db, { models: { whenOffline: "wait" } });
});
afterEach(() => { db.close(); rmSync(workspaceDir, { recursive: true, force: true }); });

const place = { at: "provider" as const };
const to = (model: string) => ({ model, place: { ...place, name: model === "codex" ? "Codex" : "Claude" } });
const answer: AnswerQueued = async ({ message, conversationId, chosen, modelId }, { signal, check, take }) => {
  check([message], to(chosen));
  sent.push(message);
  await during?.(signal!);
  signal!.throwIfAborted();
  if (!online) throw Object.assign(new ModelError("no way", "offline"), { unsent: true });
  if (!new Conversations(db).add(conversationId, { message, reply: "Re: " + message, modelId, modelUsed: chosen, onDevice: false, context: [], files: [] }, take)) throw new ModelError("gone");
};
const open = (on = db) => new ChatQueue(on, answer, () => now, () => network);
const put = (queue: ChatQueue, message: string, extra: Partial<NewQueued> = {}) => queue.add({ message, chosen: "claude", modelId: "claude", web: false, files: [], consent: queue.consent(), reach: reach(extra.chosen), ...extra })!;
/** Of a message that is written now. */
const reach = (model = "claude"): Reach => {
  const { monthlyBudgetUsd, tokenLimits } = getSettings(db).models;
  return { to: [to(model)], fallback: false, budget: monthlyBudgetUsd, limits: [tokenLimits[model] ?? 0] };
};
const reasons = (queue: ChatQueue, id: string) => queue.of(id).map(({ message, state, reason }) => [message, state, ...(reason ? [typeof reason === "string" ? reason : reason.key] : [])]);
const CHANGED = "The setting for messages without a connection has changed since, or a backup was restored. Solum does not send this by itself.";
const MIDWAY = "This was stopped while it was on its way, so it may have arrived. Solum does not send it again by itself.";
const CHAT = "This chat went on with another model or only on this computer, so Solum does not send this by itself.";

it("sends each once, in the order of its chat, when the service can be reached, and tries less and less often until then", async () => {
  const queue = open(), { conversation: { id } } = put(queue, "One");
  put(queue, "Two", { conversationId: id });
  expect(new Conversations(db).list()).toMatchObject([{ title: "One", unsent: true }]);
  expect(new Conversations(db).list("two")).toHaveLength(1);
  online = false;
  await queue.run(go);
  // Only the first, because the second comes after it.
  expect(sent).toEqual(["One"]);
  await queue.run(go); now += 14_000; await queue.run(go);
  expect(sent).toHaveLength(1);
  now += 1000; await queue.run(go); now += 15_000; await queue.run(go);
  expect(sent).toHaveLength(2);
  // Without a network not at all, and at once when there is another one.
  network = ""; now += 3_600_000; await queue.run(go); expect(sent).toHaveLength(2);
  online = true; network = "10.0.0.9"; now += 1; await queue.run(go);
  expect(sent).toEqual(["One", "One", "One", "Two"]);
  expect(new Conversations(db).turns(id).map(({ message }) => message)).toEqual(["One", "Two"]);
  expect([queue.of(id), new Conversations(db).list()[0]!.unsent]).toEqual([[], undefined]);
  await queue.run(go); expect(sent).toHaveLength(4);
});

it("sends other chats when only one service is out of reach, and a hint makes it try sooner", async () => {
  const queue = open(), away = put(queue, "Away"), near = put(queue, "Near", { chosen: "codex", modelId: "codex" });
  during = () => { online = sent.at(-1) === "Near"; };
  await queue.run(go);
  expect([sent, queue.of(away.conversation.id).length, queue.of(near.conversation.id).length]).toEqual([["Away", "Near"], 1, 0]);
  await queue.run(go); expect(sent).toHaveLength(2);
  queue.hint(); await queue.run(go); expect(sent).toHaveLength(3);
  // The clock was set back by a day.
  now -= 86_400_000; await queue.run(go); expect(sent).toHaveLength(4);
});

it("sends nothing after the setting was changed, also when it is back, and nothing after a restore", async () => {
  const queue = open(), { conversation: { id } } = put(queue, "Hello");
  updateSettings(db, { models: { whenOffline: "tell" } });
  expect(put(queue, "No")).toBeNull();
  now += 1; await new Promise((resolve) => setTimeout(resolve, 2));
  updateSettings(db, { models: { whenOffline: "wait" } });
  await queue.run(go);
  expect([sent, reasons(queue, id)]).toEqual([[], [["Hello", "held", CHANGED]]]);
  const other = put(queue, "Again").conversation.id;
  db.setSetting(GENERATION_KEY, "restored");
  await queue.run(go);
  expect([sent, reasons(queue, other)]).toEqual([[], [["Again", "held", CHANGED]]]);
  const third = put(queue, "Third").conversation.id;
  resetSettings(db);
  await queue.run(go);
  expect([sent, reasons(queue, third)]).toEqual([[], [["Third", "held", CHANGED]]]);
});

it("sends nothing from a copy of the workspace in another folder", async () => {
  const consent = open().consent(), { conversation: { id } } = put(open(), "Mine"), folder = mkdtempSync(join(tmpdir(), "solum-queue-copy-"));
  db.close(); cpSync(workspaceDir, folder, { recursive: true });
  const first = workspaceDir;
  workspaceDir = folder; db = new OneDb({ workspaceDir });
  try {
    const queue = open();
    expect([queue.consent() !== "", queue.consent() === consent]).toEqual([true, false]);
    await queue.run(go);
    expect([sent, reasons(queue, id)]).toEqual([[], [["Mine", "held", CHANGED]]]);
    expect(queue.add({ message: "Late", chosen: "claude", modelId: "claude", web: false, files: [], consent, reach: reach() })).toBeNull();
  } finally { rmSync(first, { recursive: true, force: true }); }
});

it("tells a yes from the one before it, however fast it was taken back and given again", () => {
  const queue = open(), seen = new Set<string>(), set = (whenOffline: "wait" | "tell") => updateSettings(db, { models: { whenOffline } });
  for (const back of [() => set("tell"), () => resetSettings(db, "models"), () => resetSettings(db)]) for (let n = 0; n < 50; n++) {
    const consent = queue.consent();
    expect([consent !== "", seen.has(consent)]).toEqual([true, false]);
    seen.add(consent);
    back();
    expect(queue.consent()).toBe("");
    set("wait");
    expect(queue.add({ message: "Mine", chosen: "claude", modelId: "claude", web: false, files: [], consent, reach: reach() })).toBeNull();
  }
  // The same choice saved once more changes nothing.
  const consent = queue.consent();
  set("wait"); updateSettings(db, { appearance: { theme: "dark" } });
  expect(queue.consent()).toBe(consent);
  // Another Solum on this workspace counts, too.
  const other = new OneDb({ workspaceDir: db.workspaceDir });
  updateSettings(other, { models: { whenOffline: "tell" } }); updateSettings(other, { models: { whenOffline: "wait" } });
  other.close();
  expect(queue.consent()).not.toBe(consent);
});

it("does not take the choice of one moment and the count of another, when another Solum changes it in between", () => {
  const queue = open(), other = new OneDb({ workspaceDir: db.workspaceDir }), { sqlite } = db, prepare = sqlite.prepare.bind(sqlite);
  let changed = 0;
  // Right after the choice was read, by itself or with all settings.
  const spy = vi.spyOn(sqlite, "prepare").mockImplementation((sql) => {
    const statement = prepare(sql);
    for (const way of ["get", "all"] as const) {
      const read = statement[way].bind(statement) as (...values: unknown[]) => never;
      statement[way] = (...values: unknown[]) => {
        const found = read(...values);
        if (JSON.stringify([sql, found]).includes("models.whenOffline") && !changed++) for (const whenOffline of ["tell", "wait"] as const) updateSettings(other, { models: { whenOffline } });
        return found;
      };
    }
    return statement;
  });
  const consent = queue.consent();
  spy.mockRestore(); other.close();
  expect(changed).toBe(1);
  expect([consent !== "", consent === queue.consent()]).toEqual([true, false]);
  expect(queue.add({ message: "Mine", chosen: "claude", modelId: "claude", web: false, files: [], consent, reach: reach() })).toBeNull();
});

it("does not send again what was on its way when Solum stopped, and goes on with what was not", async () => {
  const queue = open(), { conversation: { id } } = put(queue, "Crash");
  db.sqlite.exec("UPDATE chat_queue SET state = 'sending', claim = 'gone'");
  const waits = put(queue, "Waits").conversation.id;
  // Shown at once, also without a network.
  network = ""; await open().run(go);
  expect(reasons(queue, id)).toEqual([["Crash", "held", MIDWAY]]);
  network = "10.0.0.2"; await open().run(go);
  expect([sent, queue.of(waits)]).toEqual([["Waits"], []]);

  const stop = new AbortController();
  const late = put(queue, "Late").conversation.id;
  during = () => stop.abort();
  await open().run(stop.signal);
  expect(reasons(queue, late)).toEqual([["Late", "held", MIDWAY]]);
});

it("sends once when two programs have the workspace open", async () => {
  const other = new OneDb({ workspaceDir });
  try {
    const queue = open(), { conversation: { id } } = put(queue, "Once"), second = open(other);
    during = () => second.run(go);
    await Promise.all([queue.run(go), second.run(go)]);
    expect([sent, new Conversations(db).turns(id).length]).toEqual([["Once"], 1]);
    // And not when somebody else has claimed it without the lock.
    const next = put(queue, "Claimed").conversation.id;
    during = () => { db.sqlite.exec("UPDATE chat_queue SET claim = 'other'"); };
    await queue.run(go);
    expect(new Conversations(db).turns(next)).toEqual([]);
  } finally { other.close(); }
});

it("lets the user take one back, also while it is on its way, and says that it may have arrived", async () => {
  const queue = open(), { queued, conversation: { id } } = put(queue, "Oops");
  expect(queue.take(queued.id)).toMatchObject({ message: "Oops", late: false, conversation: null });
  expect([queue.take(queued.id), new Conversations(db).list()]).toEqual([null, []]);
  const { queued: { id: key }, conversation } = put(queue, "Stop");
  let aborted = false;
  during = (signal) => { expect(queue.take(key)).toMatchObject({ late: true, conversation: null }); aborted = signal.aborted; };
  await queue.run(go);
  expect([aborted, new Conversations(db).get(conversation.id), new Conversations(db).get(id)]).toEqual([true, null, null]);
});

it("holds what the user would not send like that any more, with all that comes after it", async () => {
  const queue = open();
  const cases: [string, () => void, Partial<NewQueued>?][] = [
    ["This month's budget of ${limit} is used up.", () => {
      updateSettings(db, { models: { monthlyBudgetUsd: 1 } });
      new UsageLog(db).record({ at: new Date(now).toISOString(), model: "claude", task: "chat", reason: "", status: "ok", inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, usageSource: "measured", costUsd: 2, durationMs: 1 });
    }],
    ["Your limit for Auto of {limit} tokens a month for it is reached.", () => updateSettings(db, { models: { monthlyBudgetUsd: 0, tokenLimits: { claude: 1 } } })],
    ["This goes out with words that you exclude, so Solum does not send it by itself.", () => updateSettings(db, { models: { tokenLimits: { claude: 0 } }, privacy: { excludeNotificationKeywords: ["heron"] } })],
    ["Another model would get this now than the one that you wrote it for, so Solum does not send it by itself.", () => updateSettings(db, { privacy: { excludeNotificationKeywords: [] }, models: { defaultProvider: "codex" } }), { modelId: undefined }],
    [CHAT, () => db.sqlite.exec("UPDATE conversations SET on_device = 1")],
  ];
  for (const [reason, change, extra] of cases) {
    const { conversation: { id } } = put(queue, "Heron", extra);
    put(queue, "And then?", { ...extra, conversationId: id });
    change();
    await queue.run(go);
    expect(reasons(queue, id)).toEqual([["Heron", "held", reason], ["And then?", "held", "An earlier message of this chat was not sent, so Solum did not send this one either."]]);
  }
  expect(sent).toEqual([]);
});

it("holds what waits when its chat stays here or goes on with another model", async () => {
  const queue = open(), { conversation: { id } } = put(queue, "Hello");
  queue.chatChanged(id, { modelId: "claude" }); expect(reasons(queue, id)).toEqual([["Hello", "waiting"]]);
  queue.chatChanged(id, { modelId: "ollama/small" }); expect(reasons(queue, id)).toEqual([["Hello", "held", CHAT]]);
  const second = put(queue, "Private").conversation.id;
  during = () => queue.chatChanged(second);
  await queue.run(go);
  expect(reasons(queue, second)).toEqual([["Private", "held", MIDWAY]]);
  const third = put(queue, "Off").conversation.id;
  during = () => { updateSettings(db, { models: { whenOffline: "tell" } }); queue.settle(); };
  await queue.run(go);
  expect(reasons(queue, third)).toEqual([["Off", "held", MIDWAY]]);
});

it("sends and takes in nothing while Solum is incognito, and goes on afterwards", async () => {
  const queue = open(), { conversation: { id } } = put(queue, "Hello");
  // What is still on this computer waits on. What was out may have arrived.
  const early = new ChatQueue(db, async (queued, { check, take }) => { beginIncognito(db, true); queue.rest(); return answer(queued, { signal: go, check, take }); }, () => now, () => network);
  await early.run(go);
  expect([sent, reasons(queue, id)]).toEqual([[], [["Hello", "waiting"]]]);
  const before = db.sqlite.prepare("SELECT * FROM chat_queue").all();
  await queue.run(go);
  expect(put(queue, "Secret", { conversationId: id })).toBeNull();
  expect([sent, db.sqlite.prepare("SELECT * FROM chat_queue").all()]).toEqual([[], before]);
  endIncognito(db);
  await queue.run(go);
  expect([sent, reasons(queue, id)]).toEqual([["Hello"], []]);
  for (const stops of [true, false]) {
    const next = put(queue, "Again").conversation.id;
    during = () => { beginIncognito(db, true); if (stops) queue.rest(); };
    await queue.run(go);
    expect([reasons(queue, next), new Conversations(db).turns(next)]).toEqual([[["Again", "held", MIDWAY]], []]);
    endIncognito(db);
  }
});

it("holds queued Home messages across another connection's privacy change and off/on round trip", async () => {
  const queue = open(), first = put(queue, "Private fixture");
  const original = queue.consent(), other = new OneDb({ workspaceDir });
  try {
    updateSettings(other, { privacy: { homeLocalOnly: true } });
    expect(queue.consent()).toBe("");
    updateSettings(other, { privacy: { homeLocalOnly: false } });
    expect(queue.consent()).not.toBe(original);
    await queue.run(go);
    expect(sent).toEqual([]);
    expect(queue.of(first.conversation.id)[0]).toMatchObject({state:"held",reason:{key:"Home chat privacy or offline settings changed, or a backup was restored. Solum does not send this by itself."}});
    const second = put(queue, "Web fixture", { web: true });
    const secondConsent = queue.consent();
    updateSettings(other, { privacy: { homeWebSearch: false } });
    updateSettings(other, { privacy: { homeWebSearch: true } });
    expect(queue.consent()).not.toBe(secondConsent);
    await queue.run(go);
    expect(sent).toEqual([]);
    expect(queue.of(second.conversation.id)[0]).toMatchObject({state:"held",reason:{key:"Home chat privacy or offline settings changed, or a backup was restored. Solum does not send this by itself."}});
  } finally { other.close(); }
});

it("managed canonical startup preserves legacy waiting and uncertain attempts without replay",async()=>{
  const queue=open(), {conversation:{id}}=put(queue,"old waiting");
  const uncertain=put(queue,"may have arrived",{conversationId:id});
  db.sqlite.prepare("UPDATE chat_queue SET state='sending',claim='old-claim' WHERE id=?").run(uncertain.queued.id);
  queue.holdLegacyForCanonicalHome();
  expect(queue.open().map(x=>[x.message,x.state])).toEqual([["old waiting","held"],["may have arrived","held"]]);
  expect(queue.open()[1]?.reason).toEqual({key:MIDWAY});
  await queue.run(go);
  expect(sent).toEqual([]);
  expect(queue.open()).toHaveLength(2);
  expect(new Conversations(db).turns(id)).toEqual([]);
});
