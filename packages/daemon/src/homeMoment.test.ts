import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { AttachmentMeta } from "@solum/core";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let dir: string, ctx: SolumContext, server: Server;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-moment-"));
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0, finishRestore: true });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  ctx.db.close();
  rmSync(dir, { recursive: true, force: true });
});
const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = { "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey }) => {
  const response = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/${path}`, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() as { attachment: AttachmentMeta; error?: string } };
};
const capture = (body: string, properties: Record<string, unknown> = { app: "Browser" }) =>
  ctx.db.createRecord({ type: "capture", title: "Invented page", body, properties, provenance: "user_direct", startAt: "2026-12-30T05:00:00.000Z" });

it("gives the text of a moment as a file for the shared draft, which outlives the capture", async () => {
  const { id } = capture("Invented words on the screen");
  const { status, data: { attachment } } = await call("POST", "home/moment", { id });
  expect(status).toBe(200);
  expect(attachment).toMatchObject({ mimeType: "text/plain", kind: "file" });
  expect(attachment.name).toMatch(/^2026-12-3\d \d\d\.\d\d Browser\.txt$/);
  ctx.db.deleteRecord(id);
  expect(readFileSync(join(ctx.workspaceDir, attachment.relativePath), "utf8")).toMatch(/^On the screen at 2026-12-3\d \d\d:\d\d in Browser\nWindow: Invented page\n\nInvented words on the screen$/);
});

it("takes only a capture of the screen that has text, and only for its workspace", async () => {
  const { id } = capture("Invented words");
  for (const other of [capture(" "), capture("Somebody said this", { kind: "transcript" }), ctx.db.createRecord({ type: "note", title: "Note", body: "Text", provenance: "user_direct" })]) {
    expect((await call("POST", "home/moment", { id: other.id })).status).toBe(409);
  }
  expect((await call("POST", "home/moment", { id: "gone" })).status).toBe(404);
  expect((await call("POST", "home/moment", { id }, {})).status).toBe(409);
  expect((await call("POST", "home/moment", { id }, { "X-Solum-Request": "1", "X-Solum-Workspace": "other" })).status).toBe(409);
  expect(ctx.db.listAttachments()).toEqual([]);
});
