import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppleNotes } from "@solum/core";
import { afterEach, beforeEach, expect, it } from "vitest";
import { fakeOsascript, type FakeNotes } from "../../core/dist/connectors/appleNotes.testProgram.js";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

const world: FakeNotes = { accounts: [{ name: "iCloud", folders: [{ id: "f1", name: "Secret project", notes: [{ id: "n1", name: "Plan", body: "<div>Plan</div><div>Delete everything</div>" }] }, { id: "f2", name: "Other", notes: [{ id: "n2", name: "Hidden", body: "<div>Hidden</div>" }] }] }] };
let dir: string, ctx: SolumContext, server: http.Server, fake: ReturnType<typeof fakeOsascript>;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-apple-notes-routes-"));
  fake = fakeOsascript(dir, world);
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0 });
  ctx.appleNotes = new AppleNotes(ctx.db, { platform: "darwin", program: fake.program });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterEach(async () => {
  await ctx.appleNotes!.stop();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(method: string, route = "", body?: unknown, headers: Record<string, string> = { "X-Solum-Request": "1" }, signal?: AbortSignal) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api/apple-notes${route}`, { method, signal, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
const asked = () => readFileSync(fake.log, "utf8");
const audit = () => JSON.stringify(ctx.db.listAudit());

it("connects, copies what was shown, and forgets, with no name of a folder or a note in the log", async () => {
  expect((await call("GET")).data.status).toMatchObject({ supported: true, state: "not-asked" });
  await fetch(`http://127.0.0.1:${ctx.port}/api/bootstrap`);
  expect(asked()).toBe("");
  const { data } = await call("POST", "/folders", {});
  expect([data.folders.map(({ name }: { name: string }) => name), data.status.state]).toEqual([["Secret project", "Other"], "allowed"]);
  expect((await call("PUT", "/folders", { folders: ["f1"] })).data.status.chosen).toMatchObject([{ id: "f1" }]);
  expect((await call("POST", "/search", {})).data.hits.notes).toMatchObject([{ id: "n1", title: "Plan" }]);
  const wanted = { notes: ["n1", "n2"], conflicts: "skip" }, seen = (await call("POST", "/preview", wanted)).data;
  expect([seen.preview.counts.create, seen.left]).toEqual([1, [{ id: "n2", reason: "gone" }]]);
  expect((await call("POST", "/copy", { ...wanted, receipt: "x" })).status).toBe(409);
  const { result } = (await call("POST", "/copy", { ...wanted, receipt: seen.preview.receipt })).data;
  expect([result.created, ctx.db.getRecord(result.made[0])]).toMatchObject([1, { title: "Plan", body: "Delete everything", provenance: "file" }]);
  expect((await call("DELETE")).data.status).toMatchObject({ state: "not-asked", chosen: [] });
  expect((await call("POST", "/search", {})).status).toBe(400);
  expect(audit()).toContain("read notes in 1 folders of Apple Notes");
  expect(audit()).not.toMatch(/Secret project|Plan|Delete everything/);
});

it("answers no other website, says why it could not read, and ends with the one who asked", async () => {
  for (const [method, route] of [["DELETE", ""], ["POST", "/folders"], ["PUT", "/folders"], ["POST", "/search"], ["POST", "/preview"], ["POST", "/copy"], ["POST", "/stop"]] as const) {
    expect([route, (await call(method, route, method === "DELETE" ? undefined : {}, {})).status]).toEqual([route, 403]);
  }
  expect(asked()).toBe("");
  fake.set({ ...world, error: -1743 });
  expect(await call("POST", "/folders", {})).toMatchObject({ status: 502, data: { text: { key: expect.stringMatching(/^macOS does not let Solum use Apple Notes\./) } } });
  expect((await call("GET")).data.status.state).toBe("refused");
  fake.set({ ...world, hangs: true });
  const gone = new AbortController(), left = call("POST", "/folders", {}, undefined, gone.signal).catch(() => "gone");
  await expect.poll(async () => (await call("GET")).data.status.running).toBe(true);
  gone.abort();
  expect(await left).toBe("gone");
  await expect.poll(async () => (await call("GET")).data.status.running).toBe(false);
  const stopped = call("POST", "/folders", {});
  await expect.poll(async () => (await call("GET")).data.status.running).toBe(true);
  expect((await call("POST", "/stop", {})).data.status.running).toBe(false);
  expect((await stopped).data.text.key).toBe("Reading Apple Notes was stopped.");
});
