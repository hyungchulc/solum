import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let dir: string, workspace: string, vault: string, ctx: SolumContext, server: http.Server;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "solum-notes-"));
  workspace = path.join(dir, "workspace");
  vault = path.join(dir, "vault");
  await mkdir(vault);
  await writeFile(path.join(vault, "Plan.md"), "See [[Other]]");
  await writeFile(path.join(vault, "Other.md"), "Text");
  ctx = await createSolumContext({ workspaceDir: workspace, port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  await rm(dir, { recursive: true, force: true });
});

async function call(what: string, body: object) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api/notes/${what}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ workspace, ...body }) });
  return { status: response.status, data: await response.json() };
}
const records = { destination: "records", conflicts: "skip" }, pages = { destination: "memory", conflicts: "skip" };

it("imports what the preview showed, and refuses with 409 when that is no longer so", async () => {
  const source = { path: vault, ...records }, before = ctx.db.listRecords().length;
  const { status, data: { preview } } = await call("preview", source);
  expect([status, preview.format, preview.counts]).toEqual([200, "obsidian", { create: 2, copy: 0, update: 0, duplicate: 0, conflict: 0 }]);
  expect((await call("import", source)).status).toBe(400);
  await writeFile(path.join(vault, "Other.md"), "Changed");
  const refused = await call("import", { ...source, receipt: preview.receipt });
  expect([refused.status, refused.data.text.key]).toEqual([409, "These notes, or what is here already, have changed since the preview. Nothing was imported. Look at the new preview first."]);
  expect(ctx.db.listRecords()).toHaveLength(before);
  const { data } = await call("preview", source);
  expect((await call("import", { ...source, receipt: data.preview.receipt })).data).toEqual({ result: { created: 2, updated: 0, proposed: 0, failed: [] } });
  expect(ctx.db.listRecords()).toHaveLength(before + 2);
});

it("goes only to the workspace and the connection of the memory that the user saw", async () => {
  for (const what of ["preview", "import", "export"]) {
    expect((await call(what, { path: vault, ...records, receipt: "x", records: true, workspace: "/elsewhere" })).status).toBe(409);
  }
  const source = { path: vault, ...pages }, { data: { preview } } = await call("preview", source);
  const selected = await fetch(`http://127.0.0.1:${ctx.port}/api/memory/switch`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "llm-wiki" }) });
  expect(selected.status).toBe(200);
  expect((await call("import", { ...source, receipt: preview.receipt })).status).toBe(409);
  const { data } = await call("preview", source);
  expect(data.preview.notes.map(({ target }: { target: string }) => target)).toEqual(["topics/imported/Other.md", "topics/imported/Plan.md"]);
  const { data: { result } } = await call("import", { ...source, receipt: data.preview.receipt });
  expect([result.created + result.proposed, result.failed]).toEqual([2, []]);
});

it("exports to a zip or a new folder, and takes that zip back", async () => {
  const note = ctx.db.createRecord({ type: "note", title: "한글 노트", body: "Text", provenance: "user_direct" });
  const zip = (await call("export", { records: true, ids: [note.id] })).data;
  expect(zip).toEqual({ records: 1, pages: 0, captures: 0, leftOut: [], zipBase64: expect.any(String) });
  // What the app that asks could not save is not made: it says to give a folder.
  const size = Buffer.from(zip.zipBase64, "base64").byteLength;
  expect((await call("export", { records: true, ids: [note.id], most: size })).status).toBe(200);
  expect(await call("export", { records: true, ids: [note.id], most: size - 1 })).toMatchObject({ status: 413, data: { error: "This is too much for a zip file here. Give a new folder on this computer instead." } });
  ctx.db.deleteRecord(note.id);
  const chosen = { files: [{ path: "solum.zip", contentBase64: zip.zipBase64 }], ...records }, { data } = await call("preview", chosen);
  expect(data.preview.notes).toMatchObject([{ title: "한글 노트", action: "create" }]);
  const folder = path.join(dir, "out");
  expect((await call("export", { records: true, memory: true, folder })).data).toMatchObject({ folder });
  expect(JSON.parse(await readFile(path.join(folder, "solum-export.json"), "utf8")).format).toBe(1);
  expect((await call("export", { records: true, folder })).status).toBe(400);
});

it("wants one source, whole options and a known folder", async () => {
  for (const body of [records, { ...records, path: vault, files: [{ path: "a.md", contentBase64: "" }] }, { ...records, files: [] }, { ...records, files: [{ path: 1 }] }, { path: vault }, { ...records, path: path.join(dir, "none") }]) {
    expect((await call("preview", body)).status, JSON.stringify(body)).toBe(400);
  }
});

it("imports chats of another app as they were shown, and only into this workspace", async () => {
  const chat = (uuid: string, text: string) => ({ uuid, name: text, created_at: "2026-01-02T03:04:05Z", updated_at: "2026-01-02T03:04:05Z", chat_messages: [{ sender: "human", text }, { sender: "assistant", text: "Yes" }] });
  const file = path.join(dir, "conversations.json"), send = async (what: string, body: object) => {
    const response = await fetch(`http://127.0.0.1:${ctx.port}/api/${what}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ workspace, path: file, ...body }) });
    return { status: response.status, data: await response.json() };
  };
  await writeFile(file, JSON.stringify([chat("a", "One")]));
  const { data: { preview } } = await send("chats/preview", {});
  expect(preview).toMatchObject({ counts: { create: 1 }, chats: [{ title: "One", from: "claude" }] });
  expect((await send("chats/import", {})).status).toBe(400);
  expect((await send("chats/import", { receipt: preview.receipt, workspace: "/elsewhere" })).status).toBe(409);
  await writeFile(file, JSON.stringify([chat("a", "One"), chat("b", "Two")]));
  expect(await send("chats/import", { receipt: preview.receipt })).toMatchObject({ status: 409, data: { text: { key: expect.stringContaining("These chats") } } });
  const again = (await send("chats/preview", {})).data.preview;
  expect((await send("chats/import", { receipt: again.receipt })).data).toEqual({ result: { created: 2, grown: 0 } });
  const { conversations } = await (await fetch(`http://127.0.0.1:${ctx.port}/api/conversations`)).json();
  expect(conversations).toMatchObject([{ importedFrom: "claude" }, { importedFrom: "claude" }]);
  expect((await (await fetch(`http://127.0.0.1:${ctx.port}/api/conversations/${conversations[0].id}`)).json()).turns).toMatchObject([{ reply: "Yes", modelUsed: "Claude (claude.ai)", imported: true }]);
  await writeFile(file, "{"); expect((await send("chats/preview", {})).status).toBe(400);
});
