import http from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { beginIncognito, captureChoice, endIncognito } from "@solum/core";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { captureHelper, WINDOW } from "./nativeCapture.testPrograms.js";
import { NativeCaptureOwner } from "./nativeCaptureOwner.js";
import { FREEZE_TTL_MS, PendingFreezes } from "./pendingFreeze.js";

let root: string, workspaceDir: string, helper: ReturnType<typeof captureHelper>;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "solum-freeze-"));
  workspaceDir = join(root, "workspace");
  mkdirSync(join(root, "fixture"));
  helper = captureHelper(join(root, "fixture"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const REGION = { x: 0.2, y: 0.2, width: 0.4, height: 0.4 };

describe("the screens that somebody draws on, in memory", () => {
  it("keeps one under an id, lets the question read it again, and forgets it when released or expired", async () => {
    let now = 1_000;
    const freezes = new PendingFreezes(() => now);
    const screen = { at: "2027-01-02T01:30:00.000Z", app: "Browser", title: "Page", text: Promise.resolve("Words" as string | undefined) };
    const frame = freezes.keep(screen);
    expect(frame.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(freezes.get(frame.id)).toEqual(frame);
    expect([await frame.text, await freezes.keep({ ...screen, text: Promise.resolve(undefined) }).text, await freezes.keep({ ...screen, text: Promise.reject(new Error("lost")) }).text]).toEqual(["Words", undefined, ""]);
    freezes.clear(); Object.assign(frame, freezes.keep(screen));
    expect(freezes.size).toBe(1);
    now += FREEZE_TTL_MS;
    expect(freezes.get(frame.id)).toBeUndefined();
    expect(freezes.size).toBe(0);
    // A newer one puts out the oldest, so a held picture cannot pile up.
    const kept = Array.from({ length: 5 }, () => freezes.keep(screen));
    expect(freezes.size).toBe(4);
    expect(freezes.get(kept[0]!.id)).toBeUndefined();
    expect(freezes.release(kept[4]!.id)).toBe(true);
    expect(freezes.get(kept[4]!.id)).toBeUndefined();
  });
});

describe("drawing on the screen over HTTP", () => {
  let ctx: SolumContext, server: http.Server, base: string;
  const ASKED = { "X-Solum-Request": "1" };
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = { ...ASKED, "X-Solum-Workspace": ctx.workspaceKey }) => {
    const response = await fetch(base + path, { method, headers: { ...(body !== undefined && { "Content-Type": "application/json" }), ...headers }, ...(body !== undefined && { body: JSON.stringify(body) }) });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: response.status, data: (await response.json()) as any };
  };
  const open = async () => {
    ctx = await createSolumContext({ workspaceDir, port: 0 });
    ctx.nativeCaptureRuntime!.attach((authorized) => new NativeCaptureOwner(ctx.db, helper.launch, authorized));
    server = createSolumServer(ctx);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  };
  const shut = async () => { await ctx.nativeCaptureRuntime!.close(); server.closeAllConnections(); await new Promise((done) => server.close(done)); ctx.db.close(); };
  beforeEach(open);
  afterEach(shut);

  it("takes one picture while recording is off, stores nothing, and refuses without the app header", async () => {
    expect(captureChoice(ctx.db).on).toBe(false);
    expect((await call("POST", "/api/capture/freeze", { ask: false }, {})).status).toBe(403);
    const { data } = await call("POST", "/api/capture/freeze", { ask: false });
    expect(data.freeze).toMatchObject({ state: "frozen", id: expect.stringMatching(/^[0-9a-f-]{36}$/), app: "Fixture editor", title: "Invented window" });
    expect(data.freeze.at).toEqual(expect.any(String));
    expect(typeof data.freeze.picture).toBe("string");
    expect(data.freeze.picture.startsWith("/9j/")).toBe(true);
    // What was read on it stays here until somebody asks.
    expect(Object.keys(data.freeze).sort()).toEqual(["app", "at", "id", "picture", "state", "title"]);
    // Recording stays off, and it wrote no capture record and no attachment.
    expect(captureChoice(ctx.db).on).toBe(false);
    expect(ctx.db.countRecords({ type: "capture" })).toBe(0);
    expect(ctx.db.listAttachments()).toEqual([]);
    expect(helper.log()).toContain("pixels");
  });

  it("answers before the text is read, on the display that is meant, and a question waits about a second for it", async () => {
    helper.put({ ms: 400 });
    const { data } = await call("POST", "/api/capture/freeze", { ask: false, at: { x: 720, y: 450 } });
    expect(helper.log()).toContain('question {"x":720,"y":450}');
    const text = async (answer: { data: { attachment: { id: string } } }) => readFileSync(join(workspaceDir, ctx.db.listAttachments().find(item => item.id === answer.data.attachment.id)!.relativePath), "utf8");
    expect(await text(await call("POST", "/api/home/moment", { id: data.freeze.id, region: REGION }))).toContain("예산안");
    // One that takes long goes along without it, and not later than that.
    helper.put({ ms: 20_000 });
    const slow = await call("POST", "/api/capture/freeze", { ask: false }), before = performance.now();
    const asked = await call("POST", "/api/home/moment", { id: slow.data.freeze.id, region: REGION });
    expect(performance.now() - before).toBeLessThan(3_000);
    expect(await text(asked)).toMatch(/Window: Invented window\nMarked by the user[^\n]+\n\n$/);
    for (const at of ["here", { x: 1 }, { x: 1, y: "2" }]) expect((await call("POST", "/api/capture/freeze", { ask: false, at })).status).toBe(400);
  });

  it("sends nothing of a screen whose text the user's rules refuse", async () => {
    helper.put({ fault: "refused-text" });
    const { data } = await call("POST", "/api/capture/freeze", { ask: false });
    const asked = await call("POST", "/api/home/moment", { id: data.freeze.id, region: REGION });
    expect([asked.status, asked.data.error]).toEqual([409, "Something on this screen is left out by your privacy rules, so nothing was sent."]);
    expect(ctx.db.listAttachments()).toEqual([]);
  });

  it("hands the marked part to the same home/moment files as a Timeline frame, with the text of the screen", async () => {
    const { data } = await call("POST", "/api/capture/freeze", { ask: false });
    const id = data.freeze.id as string;
    const part = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString("base64");
    const answer = await call("POST", "/api/home/moment", { id, region: REGION, picture: part });
    expect(answer.status).toBe(200);
    expect(answer.data.attachment).toMatchObject({ name: expect.stringMatching(/\.txt$/), mimeType: "text/plain" });
    expect(answer.data.picture).toMatchObject({ name: expect.stringMatching(/\.jpg$/), mimeType: "image/jpeg" });
    const meta = ctx.db.listAttachments().find(item => item.id === answer.data.attachment.id)!;
    const text = readFileSync(join(workspaceDir, meta.relativePath), "utf8");
    expect(text).toContain("On the screen at ");
    expect(text).toContain("in Fixture editor");
    expect(text).toContain("Window: Invented window");
    expect(text).toContain("Marked by the user: a part of this screen,");
    expect(text).toContain("예산안");
    // No capture record appeared: the screen lives only in memory under its id.
    expect(ctx.db.countRecords({ type: "capture" })).toBe(0);
    // A next question on the same screen uses it again.
    const again = await call("POST", "/api/home/moment", { id, region: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 } });
    expect(again.status).toBe(200);
    expect(again.data.picture).toBeUndefined();
    // The part without the region, or with something that is not a JPEG, is refused like every other mark.
    expect((await call("POST", "/api/home/moment", { id, picture: part })).status).toBe(400);
    expect((await call("POST", "/api/home/moment", { id, region: REGION, picture: Buffer.from("not a jpeg").toString("base64") })).status).toBe(415);
    // Letting go of it makes the id no longer a moment.
    expect((await call("DELETE", `/api/capture/freeze/${id}`)).data).toEqual({ released: true });
    expect((await call("POST", "/api/home/moment", { id, region: REGION })).status).toBe(404);
    expect((await call("DELETE", `/api/capture/freeze/${id}`)).data).toEqual({ released: false });
  });

  it("refuses with a reason and no picture when macOS does not allow it, and asks macOS only when told to", async () => {
    helper.put({ allowed: false, answer: true });
    expect((await call("POST", "/api/capture/freeze", { ask: false })).data.freeze).toEqual({ state: "refused", reason: "permission", permission: "missing" });
    expect(helper.count("ask")).toBe(0);
    const asked = await call("POST", "/api/capture/freeze", { ask: true });
    expect(asked.data.freeze.state).toBe("frozen");
    expect(helper.count("ask")).toBe(1);
    // Still refused when the user says no to macOS.
    helper.put({ allowed: false, answer: false });
    expect((await call("POST", "/api/capture/freeze", { ask: true })).data.freeze).toEqual({ state: "refused", reason: "permission", permission: "missing" });
    expect(ctx.pendingFreezes!.size).toBe(1);
  });

  it("refuses while Solum is incognito, and when the screen has an excluded app, a password field or no window", async () => {
    beginIncognito(ctx.db, true);
    const before = helper.log().length;
    const whileIncognito = await call("POST", "/api/capture/freeze", { ask: false });
    expect(whileIncognito.data.freeze).toEqual({ state: "refused", reason: "incognito" });
    expect(helper.log().length).toBe(before);
    endIncognito(ctx.db);
    // Nothing to take: an excluded app or private window is in front, or no ordinary window is on screen.
    helper.put({ window: null });
    expect((await call("POST", "/api/capture/freeze", { ask: false })).data.freeze).toEqual({ state: "refused", reason: "excluded" });
    // A password field is left out of the picture, and the whole picture with it.
    helper.put({ window: { ...WINDOW, secureFieldActive: true } });
    expect((await call("POST", "/api/capture/freeze", { ask: false })).data.freeze).toEqual({ state: "refused", reason: "secure" });
    expect(ctx.pendingFreezes!.size).toBe(0);
  });

  it("says so on a computer that cannot take the picture", async () => {
    await shut();
    ctx = await createSolumContext({ workspaceDir, port: 0 });
    server = createSolumServer(ctx);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    expect((await call("POST", "/api/capture/freeze", { ask: false })).data.freeze).toEqual({ state: "refused", reason: "unsupported" });
  });
});
