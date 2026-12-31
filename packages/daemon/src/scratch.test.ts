import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type AgentAsk, type ChangeState, HOME_CHANGE_TEXTS, type RecordChange, SentLog, type ToolStep } from "@solum/core";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { plannedChange } from "./homeChanges.js";

let dir: string, ctx: SolumContext, server: http.Server;
async function start() {
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0, finishRestore: true });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
}
async function stop() {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
}
beforeEach(async () => { dir = mkdtempSync(join(tmpdir(), "solum-home-changes-")); vi.stubEnv("PATH", dir); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1"); await start(); });
afterEach(async () => { await stop(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

async function call(method: string, route: string, body?: unknown, workspace = ctx.workspaceKey) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, { method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1", "X-Solum-Workspace": workspace }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
/** A stand-in for the model. It says these one after another, and keeps what it was asked. */
function model(...replies: unknown[]) {
  const asked = join(dir, "asked.json"); writeFileSync(asked, "[]");
  writeFileSync(join(dir, "claude"), `#!${process.execPath}
const fs = require("node:fs"), asked = JSON.parse(fs.readFileSync(${JSON.stringify(asked)}, "utf8"));
asked.push(fs.readFileSync(0, "utf8")); fs.writeFileSync(${JSON.stringify(asked)}, JSON.stringify(asked));
console.log(JSON.stringify({ type: "result", result: ${JSON.stringify(replies.map((reply) => JSON.stringify(reply)))}[asked.length - 1] ?? "too many" }));`, { mode: 0o755 });
  return () => JSON.parse(readFileSync(asked, "utf8")) as string[];
}
const CONSIDER = { tool: "consider_change" };
async function say(message: string) {
  const { data: { draft } } = await call("GET", "/api/home/conversation");
  const saved = await call("PATCH", "/api/home/draft", { value: message, modelId: "claude", onDevice: false, attachmentIds: [], expectedRevision: draft.revision });
  return call("POST", "/api/home/ask", { message, modelId: "claude", onDevice: false, attachmentIds: [], expectedRevision: saved.data.draft.revision });
}
const changeIn = (data: { tools?: ToolStep[] }) => data.tools!.find(({ change }) => change)!.change!;
type Which = { recordId: string; receiptId: string };
const look = async ({ recordId, receiptId }: Which) => (await call("GET", `/api/records/${recordId}/changes/${receiptId}`)).data as ChangeState;
const undo = ({ recordId, receiptId }: Which, workspace?: string) => call("POST", `/api/records/${recordId}/changes/${receiptId}/undo`, {}, workspace);
const add = (title: string, more: object = {}) => ctx.db.createRecord({ type: "task", title, status: "todo", provenance: "user_direct", ...more }).id;
const changesOf = async (id: string) => (await call("GET", `/api/records/${id}/history`)).data.changes as (RecordChange & { receipt?: { state: string } })[];


it("x", async () => {
  const out=(...a:unknown[])=>console.log(...a.map((v)=>typeof v==="string"?v:JSON.stringify(v)));
  const ev=add("팀 회의",{type:"event",startAt:new Date("2027-01-05T15:00").toISOString()});
  const p=(message:string,call:object)=>plannedChange(ctx.db,message,JSON.stringify(call));
  out("move day, no end", p("팀 회의 수요일로 옮겨줘",{tool:"change_record",title:"팀 회의",when:"2027-01-06"}));
  const ev2=add("디자인 회의",{type:"event",startAt:new Date("2027-01-05T15:00").toISOString(),endAt:new Date("2027-01-05T16:00").toISOString()});
  out("move day, with end", p("디자인 회의 수요일로 옮겨줘",{tool:"change_record",title:"디자인 회의",when:"2027-01-06"}));
  add("보고서",{dueAt:new Date("2027-01-05T15:00").toISOString()});
  out("task", p("보고서 내일로 미뤄줘",{tool:"change_record",title:"보고서",when:"2027-01-01"}));
  out("nfd", p("할 일에 우유 사기 추가해줘".normalize("NFD"),{tool:"create_task",title:"우유 사기"}));
  out("nfd2", p("우유 사기.pdf 할 일에 추가".normalize("NFD"),{tool:"create_task",title:"우유 사기.pdf"}));
  out("hash", p("Fix bug #urgent now",{tool:"create_task",title:"Fix bug #urgent"}));
  out("hash", p("할 일 추가: 책 읽기 #독서",{tool:"create_task",title:"책 읽기"}));
  out("quote", p("할 일에 '엄마한테 전화하기' 추가",{tool:"create_task",title:"엄마한테 전화하기"}));
  add("보고서 쓰기"); add("엄마 전화");
  out("archived done", p("보고서 다 했어",{tool:"change_record",title:"보고서",status:"done"}));
  void ev;void ev2;
});
