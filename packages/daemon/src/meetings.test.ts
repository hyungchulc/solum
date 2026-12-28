import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let workspaceDir: string;
let ctx: SolumContext;
let server: http.Server;

const listen = (target: http.Server) => new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
const close = (target: http.Server) => new Promise<void>((resolve) => target.close(() => resolve()));

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-meetings-"));
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  server = createSolumServer(ctx);
  await listen(server);
});

afterEach(async () => {
  await close(server);
  ctx.db.close();
  await rm(workspaceDir, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, {
    method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
}

const wav = () => {
  const bytes = Buffer.alloc(64);
  bytes.write("RIFF", 0, "latin1");
  bytes.write("WAVE", 8, "latin1");
  return bytes.toString("base64");
};

describe("meetings API", () => {
  it("runs a meeting from start to a summary saved in One DB", async () => {
    const started = await call("POST", "/api/meetings", { title: "Weekly sync" });
    expect(started.status).toBe(200);
    const id = started.data.meeting.id;
    expect((await call("POST", "/api/meetings", { title: "Again" })).status).toBe(400);

    const audio = await call("PUT", `/api/meetings/${id}/audio`, { contentBase64: wav() });
    expect(audio.status).toBe(200);
    expect(audio.data.meeting.audioMime).toBe("audio/wav");
    const played = await call("GET", `/api/meetings/${id}/audio`);
    expect(played.data.contentBase64).toBe(wav());

    expect((await call("POST", `/api/meetings/${id}/stop`)).data.meeting.status).toBe("ended");
    const transcript = await call("PATCH", `/api/meetings/${id}`, { transcript: "[00:00:01] Speaker 1: We decided to launch in March.\n[00:00:04] Speaker 2: I will send the budget by Friday." });
    expect(transcript.data.meeting.segments).toHaveLength(2);
    await call("POST", `/api/meetings/${id}/speaker`, { speaker: "Speaker 1", name: "Mina" });

    const summary = await call("POST", `/api/meetings/${id}/summary`, { locale: "ko", useModel: false });
    expect(summary.status).toBe(200);
    expect(summary.data.meeting.summary.decisions).toEqual(["Mina: We decided to launch in March."]);
    const record = ctx.db.getRecord(summary.data.meeting.recordId);
    expect(record?.title).toBe("Weekly sync");
    expect(record?.tags).toContain("meeting");
    expect(record?.body).toContain("## 결정 사항");
    expect(ctx.db.listAttachments(record!.id).map((item) => item.mimeType)).toEqual(["audio/wav"]);

    // Summarizing again updates the same note.
    const again = await call("POST", `/api/meetings/${id}/summary`, { useModel: false });
    expect(again.data.meeting.recordId).toBe(record!.id);
    expect(ctx.db.listRecords().filter((item) => item.tags.includes("meeting"))).toHaveLength(1);

    const proposal = await call("POST", `/api/meetings/${id}/memory`, { locale: "en" });
    expect(proposal.status).toBe(200);
    expect(["pending", "committed"]).toContain(proposal.data.proposal.status);
    expect(proposal.data.proposal.path).toMatch(/^05-daily\/meetings\/\d{4}-\d{2}-\d{2}-weekly-sync\.md$/);

    const list = await call("GET", "/api/meetings");
    expect(list.data.meetings).toHaveLength(1);
    expect(list.data.active).toBeNull();
  });

  it("refuses files that are not recordings, and answers 404 for unknown meetings", async () => {
    const { data } = await call("POST", "/api/meetings", {});
    const id = data.meeting.id;
    expect((await call("PUT", `/api/meetings/${id}/audio`, { contentBase64: Buffer.from("not audio at all").toString("base64") })).status).toBe(400);
    expect((await call("GET", `/api/meetings/${id}/audio`)).status).toBe(404);
    expect((await call("POST", `/api/meetings/${id}/summary`, { useModel: false })).status).toBe(400);
    expect((await call("PATCH", "/api/meetings/missing", { title: "x" })).status).toBe(404);
    expect((await call("DELETE", "/api/meetings/missing")).status).toBe(404);
  });

  it("keeps preferences and reports detection and transcription status", async () => {
    expect((await call("PATCH", "/api/meetings/prefs", { shortcut: "M" })).status).toBe(400);
    const prefs = await call("PATCH", "/api/meetings/prefs", { shortcut: "Ctrl+Alt+R", detectApps: false });
    expect(prefs.data.prefs).toEqual({ shortcut: "Ctrl+Alt+R", detectApps: false });
    const detection = await call("GET", "/api/meetings/detection");
    expect(detection.data.apps).toEqual([]);
    const transcription = await call("GET", "/api/meetings/transcription");
    expect(transcription.status).toBe(200);
    expect(transcription.data).toHaveProperty("whisper");
  });
});
