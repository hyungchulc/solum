import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getSettings, HOME_CHANGE_TEXTS, PERSONAL_TOUCHES_RULE, updateSettings } from "@solum/core";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { plannedChange } from "./homeChanges.js";
import { runHomeReadTools } from "./homeReadTools.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

/** More than sixty characters, without a word for code or analysis: an ordinary message in the main conversation. */
const ORDINARY = "We just finished the kitchen renovation project tonight, so what should I do with the leftover tiles and tools?";

let dir: string, ctx: SolumContext, server: Server;
type Sent = { system: string; prompt: string };
const sent = (): Sent[] => existsSync(join(dir, "log")) ? JSON.parse(readFileSync(join(dir, "log"), "utf8")) : [];
const answer = (text: string) => ({ answer: text });

/** A stand-in for a model on a stubbed PATH: says these one after another and keeps what it was sent. */
function script(...replies: Record<string, unknown>[]) {
  rmSync(join(dir, "log"), { force: true });
  writeFileSync(join(dir, "claude"), `#!${process.execPath}
const fs=require("node:fs"),log=${JSON.stringify(join(dir, "log"))},replies=${JSON.stringify(replies)};
const calls=fs.existsSync(log)?JSON.parse(fs.readFileSync(log,"utf8")):[];
calls.push({prompt:fs.readFileSync(0,"utf8"),system:fs.readFileSync("instructions.txt","utf8")});fs.writeFileSync(log,JSON.stringify(calls));
const reply=replies[calls.length-1]??{answer:"UNEXPECTED"};
console.log(JSON.stringify({type:"result",is_error:false,result:JSON.stringify(reply)}));
`);
  runnable(join(dir, "claude"));
}
async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}${route}`, {
    method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey }, ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  return { status: response.status, data: await response.json() as { reply?: string; error?: string } };
}
async function ask(message: string) {
  const { data } = await call("GET", "/api/home/conversation");
  const draft = await call("PATCH", "/api/home/draft", { value: message, modelId: "claude", onDevice: false, attachmentIds: [], expectedRevision: (data as unknown as { draft: { revision: number } }).draft.revision });
  return call("POST", "/api/home/ask", { message, modelId: "claude", onDevice: false, attachmentIds: [], expectedRevision: (draft.data as unknown as { draft: { revision: number } }).draft.revision });
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 30, 9) });
  dir = mkdtempSync(join(tmpdir(), "solum-touches-"));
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

describe("small human moments (#952)", () => {
  it("lets the main conversation end with one short line of its own when the moment is there, with the facts of this moment", async () => {
    vi.setSystemTime(new Date(2026, 11, 18, 9, 0));
    script(answer("Noted."));
    expect((await ask("Please remember that the kitchen renovation is almost done and I will tell you when it is finished.")).status).toBe(200);
    // A project that was open for forty days was finished just now.
    const project = ctx.db.createRecord({ type: "project", title: "Kitchen renovation", body: "Tiles and shelves.", provenance: "user_direct" });
    ctx.db.sqlite.prepare("UPDATE records SET created_at = ?, updated_at = ? WHERE id = ?").run("2026-11-21T08:00:00.000Z", "2026-11-21T08:00:00.000Z", project.id);
    vi.setSystemTime(new Date(2027, 0, 1, 0, 5));
    ctx.db.updateRecord(project.id, { status: "done" }, "desktop_ui");
    script(answer("Happy new year."));
    const second = await ask(ORDINARY);
    expect(second.status, second.data.error).toBe(200);
    const last = sent().at(-1)!;
    expect(last.system).toContain(PERSONAL_TOUCHES_RULE);
    expect(last.system).toMatch(/On the user's computer: Friday, 2027-01-01, 00:05 \(.+\)\./);
    expect(last.system).toContain("The user's last message in this conversation was at");
    expect(last.system).toMatch(/14 days ago\./);
    expect(last.system).toContain('project "Kitchen renovation"');
    expect(last.system).toContain("created 2026-11-21");
  });

  it("never gives it to a quick question, and gives nothing when Personal touches are off, in any language", async () => {
    script(answer("It is nine."));
    expect((await ask("What time is it?")).status).toBe(200);
    expect(sent().at(-1)!.system).not.toContain(PERSONAL_TOUCHES_RULE);
    expect(sent().at(-1)!.system).not.toContain("The user's last message in this conversation");
    updateSettings(ctx.db, { general: { personalTouches: false } });
    script(answer("Done."));
    expect((await ask(ORDINARY)).status).toBe(200);
    expect(sent().at(-1)!.system).not.toContain(PERSONAL_TOUCHES_RULE);
    expect(sent().at(-1)!.system).not.toContain("The user's last message in this conversation");
    script(answer("네."));
    expect((await ask("부엌 리모델링이 어젯밤에 드디어 다 끝났어요. 남은 타일과 도구는 어떻게 할지 같이 생각해 주세요.")).status).toBe(200);
    expect(sent().at(-1)!.system).not.toContain(PERSONAL_TOUCHES_RULE);
  });

  it("never gives it to a message written for somebody else or to a saved case", async () => {
    script(answer("hi"));
    const channel = await runHomeReadTools(ctx.db, ctx.memoryHub, { message: ORDINARY, modelId: "claude", directReply: true, situation: "A message from Slack." }, new AbortController().signal, () => {});
    expect(channel.directReply?.reply).toBe("hi");
    expect(sent().at(-1)!.system).not.toContain(PERSONAL_TOUCHES_RULE);
    script(answer("hi"));
    await runHomeReadTools(ctx.db, ctx.memoryHub, { message: ORDINARY, modelId: "claude", directReply: true, usedFor: "answer_eval" }, new AbortController().signal, () => {});
    expect(sent().at(-1)!.system).not.toContain(PERSONAL_TOUCHES_RULE);
    // A question asked in the small Quick Ask window, however long.
    script(answer("hi"));
    await runHomeReadTools(ctx.db, ctx.memoryHub, { message: ORDINARY, modelId: "claude", directReply: true, quick: true, moment: "The user's last message in this conversation was at 2026-12-18 09:00, 23 days ago." }, new AbortController().signal, () => {});
    expect(sent().at(-1)!.system).not.toContain(PERSONAL_TOUCHES_RULE);
    expect(sent().at(-1)!.system).not.toContain("The user's last message in this conversation");
  });

  it("turns Personal touches off when the person says to leave them out, and says so", async () => {
    script({ tool: "consider_change" }, { tool: "personal_touches_off" });
    const res = await ask("Leave the personal touches out of your answers from now on, please.");
    expect(res.status, res.data.error).toBe(200);
    expect(res.data.reply).toBe(HOME_CHANGE_TEXTS.touchesOff);
    expect(getSettings(ctx.db).general.personalTouches).toBe(false);
    script(answer("Understood."));
    expect((await ask("Tell me what else you can help me with around the house this weekend.")).status).toBe(200);
    expect(sent().at(-1)!.system).not.toContain(PERSONAL_TOUCHES_RULE);
  });

  it("reads a request to leave personal touches out as a choice about answers, and nothing else", () => {
    expect(plannedChange(ctx.db, "Leave that out.", JSON.stringify({ tool: "personal_touches_off" }))).toEqual({ made: "preference", personalTouches: false });
    for (const call of [{ tool: "personal_touches_off", title: "Kitchen" }, { tool: "personal_touches_off", status: "done" }]) {
      expect(plannedChange(ctx.db, "Leave that out.", JSON.stringify(call))).toEqual({ refused: "unclear" });
    }
  });
});
