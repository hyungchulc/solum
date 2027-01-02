import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { UsageLog, wavHeader } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let workspaceDir: string;
let ctx: SolumContext;
let server: http.Server;

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-api-guards-"));
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  await rm(workspaceDir, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown, headers?: Record<string, string>) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, {
    method, headers: { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : undefined };
}

describe("recording audio input", () => {
  it("refuses a piece that is not strict base64, or has no place in the recording", async () => {
    const started = await call("POST", "/api/recording", { title: "Meeting" });
    expect(started.status).toBe(200);
    const { record, lease } = started.data;
    const piece = Buffer.alloc(4, 1).toString("base64");
    // Characters that are not base64 must not be skipped into a shorter piece.
    const before = ctx.db.sqlite.prepare("SELECT bytes, heard_at FROM recordings").get();
    for (const contentBase64 of ["!!!!", "AA!A", `${piece}=`, "==", "A=", "AQEBAQ=", "AQEBAh==", "AQEBAh", "AQJ="]) {
      const refused = await call("POST", "/api/recording/audio", { lease, offset: 0, contentBase64 });
      expect(refused.status, contentBase64).toBe(400);
      expect(refused.data.error).toContain("contentBase64");
      expect((await call("GET", "/api/recording")).data.recording.ms).toBe(0);
      expect(ctx.db.sqlite.prepare("SELECT bytes, heard_at FROM recordings").get()).toEqual(before);
    }
    // An empty piece only says that the window is still there, and a valid one is kept.
    expect(await call("POST", "/api/recording/audio", { lease, offset: 0, contentBase64: "" })).toMatchObject({ status: 200, data: { bytes: 0 } });
    expect((await call("POST", "/api/recording/audio", { lease, offset: -2, contentBase64: piece })).status).toBe(400);
    expect((await call("POST", "/api/recording/audio", { lease, offset: 1, contentBase64: piece })).status).toBe(400);
    expect(await call("POST", "/api/recording/audio", { lease, offset: 0, contentBase64: piece })).toMatchObject({ status: 200, data: { bytes: 4 } });
    expect((await call("POST", "/api/recording/audio", { lease, offset: 4, contentBase64: `data:application/octet-stream;base64,${piece}` })).data).toEqual({ bytes: 8 });
    expect(await call("POST", "/api/recording/audio", { lease, offset: 8, contentBase64: piece.replace(/=+$/, "") })).toMatchObject({ status: 200, data: { bytes: 12 } });
    expect((await call("POST", "/api/recording/end", { recordId: record.id })).status).toBe(200);
  });
});

describe("attachment Base64 input", () => {
  it("rejects invalid padding and pad bits without creating an attachment, and preserves valid encodings", async () => {
    for (const contentBase64 of ["==", "A=", "AQEBAQ=", "AQEBAh==", "AQJ", "AQJ="]) {
      const refused = await call("POST", "/api/upload", { name: "dummy.bin", contentBase64 });
      expect(refused, contentBase64).toMatchObject({ status: 400, data: { error: "contentBase64 is not valid base64." } });
    }
    expect(ctx.db.sqlite.prepare("SELECT COUNT(*) AS n FROM attachments").get()).toEqual({ n: 0 });
    for (const [contentBase64, expected] of [
      ["", []], ["AQ==", [1]], ["AQ", [1]], ["AQI=", [1, 2]], ["AQI", [1, 2]],
      ["AQID", [1, 2, 3]], ["data:application/octet-stream;base64,AQ I=\n", [1, 2]],
    ] as const) {
      const uploaded = await call("POST", "/api/upload", { name: "dummy.bin", contentBase64 });
      expect(uploaded.status, contentBase64).toBe(200);
      expect(await readFile(path.join(workspaceDir, uploaded.data.attachment.relativePath))).toEqual(Buffer.from(expected));
    }
  });
});

describe("files that are larger than a request", () => {
  const send = async (name: string, bytes: Buffer) => {
    const { data: { id } } = await call("POST", "/api/upload/pieces", { name, bytes: bytes.length }) as { data: { id: string } };
    for (let offset = 0; offset < bytes.length; offset += 20_000) {
      expect(await call("POST", `/api/upload/pieces/${id}`, { offset, contentBase64: bytes.subarray(offset, offset + 20_000).toString("base64") })).toEqual({ status: 200, data: {} });
    }
    return id;
  };
  const left = () => readdir(path.join(workspaceDir, "incoming"));

  it("come in pieces, and then are attached or become a meeting", async () => {
    const film = Buffer.alloc(50_000, 7), sound = Buffer.concat([wavHeader(64_000), Buffer.alloc(64_000, 1)]), asked = { "X-Solum-Request": "1" };
    const { data: { attachment } } = await call("POST", "/api/upload", { name: "Trip.mp4", mimeType: "video/mp4", kind: "file", pieces: await send("Trip.mp4", film) });
    expect(attachment).toMatchObject({ name: "Trip.mp4", mimeType: "video/mp4", sizeBytes: 50_000 });
    expect(await readFile(path.join(workspaceDir, attachment.relativePath))).toEqual(film);
    const meeting = { pieces: await send("Call.wav", sound), title: " Call ", changedAt: Date.parse("2026-12-30T10:00:02Z") };
    expect((await call("POST", "/api/recording/file", meeting)).status).toBe(403);
    const { status, data: { record } } = await call("POST", "/api/recording/file", meeting, asked);
    expect(status).toBe(200); expect(record).toMatchObject({ title: "Call", startAt: "2026-12-30T10:00:00.000Z", endAt: "2026-12-30T10:00:02.000Z", properties: { kind: "meeting" } });
    expect(await readFile(path.join(workspaceDir, record.attachments[0].relativePath))).toEqual(sound);
    // What is no sound makes no meeting, and is not kept.
    const text = { key: "Only the Solum app on a Mac can read this kind of file." };
    expect(await call("POST", "/api/recording/file", { pieces: await send("a.pdf", film), title: "A" }, asked)).toMatchObject({ status: 400, data: { text } });
    expect(await left()).toEqual([]);
  });

  it("are not attached before all of it is there, and go when they are not wanted", async () => {
    const { data: { id } } = await call("POST", "/api/upload/pieces", { name: "a.mov", bytes: 10 });
    const early = await call("POST", "/api/upload", { name: "a.mov", pieces: id });
    expect(early).toMatchObject({ status: 400, data: { text: { key: "The file did not come whole. Add it again." } } });
    expect((await call("DELETE", `/api/upload/pieces/${id}`)).status).toBe(200);
    expect(await left()).toEqual([]);
    expect((await call("POST", `/api/upload/pieces/${id}`, { offset: 0, contentBase64: "AQ==" })).status).toBe(400);
    expect((await call("POST", "/api/upload/pieces", { name: "a.mov", bytes: "10" })).status).toBe(400);
    expect(ctx.db.listAttachments()).toEqual([]);
  });
});

describe("memory plugin names", () => {
  it("does not take an inherited object key for a plugin", async () => {
    for (const id of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
      const response = await call("DELETE", `/api/memory/plugins/${id}`);
      expect(response.status, id).toBe(404);
      expect(response.data.error).toBe("Memory plugin not found.");
    }
    expect(ctx.db.getSetting("memory.plugins")).toBeNull();
    expect((await call("GET", "/api/memory/plugins")).data.plugins).toEqual([]);
  });
});

describe("usage report", () => {
  it("keeps the days and the calls it reads within a bound", async () => {
    expect((await call("GET", "/api/usage").then(({ status, data }) => ({ status, days: data.days })))).toEqual({ status: 200, days: 30 });
    expect((await call("GET", "/api/usage?days=0")).data.days).toBe(30);
    for (const days of ["3651", "100000000", "999999999999"]) {
      const refused = await call("GET", `/api/usage?days=${days}`);
      expect(refused.status, days).toBe(400);
      expect(refused.data.error).toBe("days must be at most 3650.");
    }
    expect((await call("GET", "/api/usage?days=3650")).status).toBe(200);
    const log = new UsageLog(ctx.db);
    for (let i = 0; i < 505; i++) {
      log.record({ at: new Date().toISOString(), model: "solum-local", task: "chat", reason: "test", status: "ok",
        inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, usageSource: "unknown", durationMs: 1 });
    }
    expect((await call("GET", "/api/usage?limit=100000")).data.calls).toHaveLength(500);
    expect((await call("GET", "/api/usage?limit=3")).data.calls).toHaveLength(3);
  });
});
