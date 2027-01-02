import http from "node:http";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureInterruptions, delayedCapture, pauseCapture, beginIncognito, CAPTURE_CONSENT_KEY, captureChoice, chooseCapture, endIncognito, mayCapture, OneDb, updateSettings } from "@solum/core";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { captureHelper, WINDOW, type Screen } from "./nativeCapture.testPrograms.js";
import { NativeCaptureOwner } from "./nativeCaptureOwner.js";
import { NativeCaptureRuntime, PERMISSION_MS, trayCapture } from "./nativeCaptureRuntime.js";

let root: string, workspaceDir: string, helper: ReturnType<typeof captureHelper>;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "solum-capture-runtime-"));
  workspaceDir = join(root, "workspace");
  mkdirSync(join(root, "fixture"));
  helper = captureHelper(join(root, "fixture"));
});
afterEach(() => {
  const second = helper.count("second");
  rmSync(root, { recursive: true, force: true });
  expect(second, "two helpers that look at the screen").toBe(0);
});

describe("when it records", () => {
  let db: OneDb, runtime: NativeCaptureRuntime, now: { ms: number; run: () => void } | undefined;
  const clock = {
    after: (ms: number, run: () => void) => { now = { ms, run }; return now as unknown as ReturnType<typeof setTimeout>; },
    cancel: (timer: ReturnType<typeof setTimeout>) => { if (now as unknown === timer) now = undefined; },
  };
  const begin = (screen: Partial<Screen> = {}) => {
    helper.put(screen);
    runtime = new NativeCaptureRuntime(db, clock);
    runtime.attach((authorized) => new NativeCaptureOwner(db, helper.launch, authorized));
  };
  /** Lets the time that it waits for pass, until it waits again. */
  const next = async () => {
    const { ms, run } = now!;
    now = undefined; run();
    await vi.waitFor(() => expect(now).toBeDefined(), { timeout: 5000 });
    return ms;
  };
  const stored = () => db.countRecords({ type: "capture" });
  beforeEach(() => { now = undefined; db = new OneDb({ workspaceDir }); });
  afterEach(async () => { await runtime?.close(); db.close(); });

  it("starts no helper before the user has said yes, and none after they took it back", async () => {
    begin(); runtime.follow();
    updateSettings(db, { connections: { repriseCaptureEnabled: true } }); runtime.follow();
    expect([now, helper.log(), runtime.status()]).toEqual([undefined, [], { supported: true, state: "off", permission: "unknown" }]);
    chooseCapture(db, true); runtime.follow();
    expect(runtime.status()).toMatchObject({ state: "waiting", why: "starting" });
    expect([await next(), stored(), now!.ms]).toEqual([0, 1, 3_000]);
    expect(runtime.status()).toMatchObject({ supported: true, state: "recording", permission: "allowed", since: expect.any(String), last: expect.any(String) });
    // The same helper goes on.
    expect([await next(), stored(), helper.count("start")]).toEqual([3_000, 2, 1]);
    chooseCapture(db, false); runtime.follow();
    expect([now, runtime.status().state]).toEqual([undefined, "off"]);
  });

  it("goes on after a restart where the choice still holds, and not after a restore", async () => {
    begin(); chooseCapture(db, true); runtime.follow(); await next(); await runtime.close(); await helper.gone();
    db.close(); db = new OneDb({ workspaceDir }); now = undefined;
    begin(); runtime.follow(); await next();
    expect([stored(), runtime.status().state]).toEqual([2, "recording"]);
    await runtime.close(); now = undefined;
    db.setSetting("workspace.generation", "after-a-restore");
    begin(); runtime.follow();
    expect([now, runtime.status().state, helper.count("start")]).toEqual([undefined, "off", 2]);
  });

  it("waits for one more yes in a workspace that recorded a window before the whole display was recorded", async () => {
    begin(); chooseCapture(db, true);
    // A yes of the older version: it named the window in front only.
    const note = db.getSetting<Record<string, unknown>>(CAPTURE_CONSENT_KEY)!;
    db.setSetting(CAPTURE_CONSENT_KEY, { ...note, scope: undefined });
    runtime.follow();
    expect([now, runtime.status(), helper.log()]).toEqual([undefined, { supported: true, state: "waiting", why: "scope", permission: "unknown" }, []]);
    // The one yes to the whole display lets it go on by itself.
    chooseCapture(db, true); runtime.follow();
    expect(runtime.status()).toMatchObject({ state: "waiting", why: "starting" });
    expect(await next()).toBe(0);
    expect([stored(), runtime.status().state]).toEqual([1, "recording"]);
  });

  it("waits for the permission and begins by itself once it is there", async () => {
    begin({ allowed: false }); chooseCapture(db, true); runtime.follow(); await next();
    expect([runtime.status(), now!.ms]).toMatchObject([{ state: "waiting", why: "permission", permission: "missing" }, PERMISSION_MS]);
    expect(helper.log()).toEqual(["start"]);
    expect((await runtime.look()).permission).toBe("missing");
    helper.put({ answer: true });
    expect(await runtime.look(true)).toMatchObject({ permission: "allowed", state: "waiting", why: "starting" });
    expect([helper.count("ask"), now!.ms]).toEqual([1, 0]);
    await next();
    expect([stored(), runtime.status().state]).toEqual([1, "recording"]);
    // Taken away while it records.
    helper.put({ allowed: false }); await next();
    expect([stored(), runtime.status()]).toMatchObject([1, { state: "waiting", why: "permission", permission: "missing" }]);
    helper.put({ allowed: true }); expect(await next()).toBe(PERMISSION_MS);
    expect([stored(), runtime.status().state]).toEqual([2, "recording"]);
  });

  it("backs off to five minutes, keeps one notice and recovers immediately on a fresh grant", async () => {
    begin({ allowed: false }); chooseCapture(db, true); runtime.follow(); await next();
    expect(trayCapture(runtime.status())).toEqual({ capture: "waiting", captureWait: "permission" });
    const [{ from }] = captureInterruptions(db);
    expect(delayedCapture(db, new Date(from + 119_999))).toEqual([]);
    const notice = delayedCapture(db, new Date(from + 120_000));
    expect(notice).toMatchObject([{ kind: "capture_delayed", permission: true }]);
    let elapsed = 0;
    while (elapsed + now!.ms < 3600_000) elapsed += await next();
    expect([helper.count("start"), now!.ms]).toEqual([15, 300_000]);
    expect(delayedCapture(db, new Date(from + elapsed))).toEqual(notice);
    helper.put({ allowed: true });
    await Promise.all([runtime.look(), runtime.look()]);
    expect([helper.count("start"), await next(), stored()]).toEqual([16, 0, 1]);
    expect(delayedCapture(db, new Date(from + elapsed))).toEqual([]);
    helper.put({ allowed: false });
    await runtime.look();
    expect(trayCapture(runtime.status())).toEqual({ capture: "waiting", captureWait: "permission" });
    expect(delayedCapture(db, new Date())).toMatchObject([{ permission: true }]);
    expect(now!.ms).toBe(PERMISSION_MS);
  });

  it("names interruptions even after a restart and clears the live notice on unsupported platforms", async () => {
    begin({ allowed: false }); chooseCapture(db, true); runtime.follow(); await next();
    pauseCapture(db, true); runtime.follow();
    beginIncognito(db, true); pauseCapture(db, false); runtime.follow();
    expect(runtime.status().why).toBe("incognito");
    endIncognito(db); helper.put({ allowed: true }); runtime.follow(); await next();
    await runtime.close(); db.close(); db = new OneDb({ workspaceDir });
    expect(captureInterruptions(db)).toMatchObject(["permission", "paused", "incognito"].map(reason => ({ reason, until: expect.any(Number) })));
    runtime = new NativeCaptureRuntime(db, clock);
    runtime.follow();
    expect(await runtime.look(true)).toEqual({ supported: false, state: "off", permission: "unknown" });
    expect([now, delayedCapture(db, new Date(Date.now() + 180_000))]).toEqual([undefined, []]);
  });

  it("waits five minutes for first OCR without a private frame or a capture timeout", async () => {
    begin({ holdWarm: true }); chooseCapture(db, true); runtime.follow();
    const start = now!.run; now = undefined;
    vi.useFakeTimers();
    try {
      start();
      await vi.waitFor(() => expect(helper.count("warm")).toBe(1), { timeout: 5000 });
      await vi.advanceTimersByTimeAsync(300_000);
      expect([runtime.status().why, helper.log(), stored()]).toEqual(["preparing", ["start", "warm"], 0]);
      expect(delayedCapture(db, new Date())).toMatchObject([{ permission: false }]);
    } finally { vi.useRealTimers(); helper.releaseWarm(); }
    await vi.waitFor(() => expect(stored()).toBe(1), { timeout: 5000 });
    expect([helper.count("start"), runtime.status().state]).toEqual([1, "recording"]);
  });

  it("discards an in-flight picture as soon as a fresh check sees a revocation", async () => {
    begin({ ms: 2000 }); chooseCapture(db, true); runtime.follow();
    now!.run();
    await vi.waitFor(() => expect(helper.count("pixels")).toBe(1), { timeout: 5000 });
    helper.put({ allowed: false });
    expect(await runtime.look()).toMatchObject({ state: "waiting", why: "permission" });
    expect([stored(), now!.ms]).toEqual([0, PERMISSION_MS]);
    expect(delayedCapture(db, new Date())).toMatchObject([{ permission: true }]);
  });

  it("looks at nothing while Solum is incognito, and says so", async () => {
    begin(); chooseCapture(db, true); runtime.follow(); await next();
    beginIncognito(db, true);
    expect(runtime.status()).toMatchObject({ state: "waiting", why: "incognito" });
    const before = helper.log().length;
    await next(); await next();
    expect([helper.log().length, stored()]).toEqual([before, 1]);
    endIncognito(db); await next();
    expect([stored(), runtime.status().state]).toEqual([2, "recording"]);
  });

  it("tries again less and less often when the helper fails", async () => {
    begin({ fault: "dead" }); chooseCapture(db, true); runtime.follow();
    const waits: number[] = [];
    for (let round = 0; round < 7; round++) { await next(); waits.push(now!.ms / 1000); }
    expect([waits, runtime.status()]).toMatchObject([[15, 30, 60, 120, 240, 300, 300], { state: "waiting", why: "helper" }]);
    helper.put({ fault: "" }); await next();
    expect([stored(), runtime.status().state, now!.ms]).toEqual([1, "recording", 3_000]);
  });

  it("tells when macOS gives no picture any more, and goes on by itself with another helper", async () => {
    begin(); chooseCapture(db, true); runtime.follow(); await next();
    const later = () => delayedCapture(db, new Date(Date.now() + 120_000));
    helper.put({ fault: "failed" }); await next();
    expect([runtime.status().state, now!.ms]).toEqual(["recording", 3_000]);
    const waits: number[] = [];
    for (let round = 0; round < 4; round++) { await next(); waits.push(now!.ms / 1000); }
    expect([waits, helper.count("start"), runtime.status()]).toMatchObject([[3, 15, 30, 60], 3, { state: "waiting", why: "helper", permission: "allowed" }]);
    expect(later()).toMatchObject([{ kind: "capture_delayed", permission: false, failed: true }]);
    helper.put({ fault: "" }); await next();
    expect([stored(), runtime.status(), now!.ms, later()]).toMatchObject([2, { state: "recording" }, 3_000, []]);
  });

  it("takes another interval at once", async () => {
    begin(); chooseCapture(db, true); runtime.follow(); await next();
    expect(now!.ms).toBe(3_000);
    updateSettings(db, { connections: { captureIntervalSec: 5 } }); runtime.follow();
    expect(now!.ms).toBe(5_000);
  });

  it("takes the picture of a question with the helper that is there, also while that reads a screen of its own", async () => {
    begin(); chooseCapture(db, true); runtime.follow(); await next();
    const taken = await runtime.freeze(false, { x: 1, y: 2 });
    expect(taken.state === "frozen" && await taken.text).toBe("synthetic nightjar 예산안");
    expect([helper.count("start"), helper.count('question {"x":1,"y":2}'), stored()]).toEqual([1, 1, 1]);
    // In the middle of a screen of its own.
    helper.put({ ms: 1_000 });
    const { run } = now!; now = undefined; run();
    await vi.waitFor(() => expect(helper.count("pixels")).toBe(3), { timeout: 5000 });
    helper.put({ ms: 0 });
    const beside = await runtime.freeze();
    expect([beside.state, stored(), helper.count("start")]).toEqual(["frozen", 2, 1]);
    expect(db.listRecords({ captures: true })[0]!.body).toBe("");
    await vi.waitFor(() => expect(db.listRecords({ captures: true })[0]!.body).toBe("synthetic nightjar 예산안"), { timeout: 5000 });
    expect(runtime.status().state).toBe("recording");
  });

  it("goes on with the helper of a question when recording is switched on meanwhile, and lets a question outlive it", async () => {
    begin({ ms: 600 });
    const taken = await runtime.freeze();
    chooseCapture(db, true); runtime.follow(); await next();
    expect([taken.state === "frozen" && await taken.text, stored(), helper.count("start")]).toEqual(["synthetic nightjar 예산안", 1, 1]);
    await next();
    expect([stored(), helper.count("start"), runtime.status().state]).toEqual([2, 1, "recording"]);
    // Switched off while a question waits for its picture: another helper takes that.
    const asked = runtime.freeze();
    chooseCapture(db, false); runtime.follow();
    expect([(await asked).state, helper.count("start"), stored()]).toEqual(["frozen", 2, 2]);
  });

  it("starts a helper for a question while nothing is recorded, which ends when the text is read or Solum quits", async () => {
    begin({ ms: 300 });
    const ports: NativeCaptureOwner[] = [];
    runtime.attach((authorized) => { const port = new NativeCaptureOwner(db, helper.launch, authorized); ports.push(port); return port; });
    const taken = await runtime.freeze();
    expect([taken.state, ports[0]!.alive]).toEqual(["frozen", true]);
    expect(taken.state === "frozen" && await taken.text).toBe("synthetic nightjar 예산안");
    expect(ports[0]!.alive).toBe(false);
    helper.put({ window: null });
    expect([await runtime.freeze(), ports[0]!.alive]).toEqual([{ state: "refused", reason: "excluded" }, false]);
    helper.put({ window: WINDOW, ms: 5_000 });
    const last = await runtime.freeze();
    await runtime.close();
    expect([last.state === "frozen" && await last.text, ports.map(({ alive }) => alive), stored(), helper.count("start")]).toEqual(["", [false], 0, 3]);
  });

  it("ends an attempt in the middle when Solum quits", async () => {
    begin({ ms: 400 }); chooseCapture(db, true); runtime.follow();
    now!.run();
    await vi.waitFor(() => expect(helper.count("pixels")).toBe(1));
    await runtime.close();
    expect([stored(), runtime.status().supported]).toEqual([0, false]);
  });
});

describe("over HTTP", () => {
  let ctx: SolumContext, server: http.Server, base: string;
  const ASKED = { "X-Solum-Request": "1" };
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = ASKED) => {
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
  const shut = async () => { await ctx.nativeCaptureRuntime!.close(); await helper.gone(); server.closeAllConnections(); await new Promise((done) => server.close(done)); ctx.db.close(); };
  beforeEach(open);
  afterEach(shut);
  const state = async () => (await call("GET", "/api/capture")).data.capture;
  const permission = async () => (await call("GET", "/api/permissions")).data.permissions.find(({ kind }: { kind: string }) => kind === "capture");

  it("goes from the switch over the question of macOS to a picture in the Timeline and the search, and off again", async () => {
    helper.put({ allowed: false, answer: true });
    updateSettings(ctx.db, { connections: { captureIntervalSec: 1 } });
    expect(await state()).toEqual({ supported: true, state: "off", permission: "unknown" });
    expect((await call("PATCH", "/api/capture", { on: true }, {})).status).toBe(403);
    expect((await call("PATCH", "/api/capture", { on: true })).data.capture).toMatchObject({ state: "waiting", why: "starting" });
    await vi.waitFor(async () => expect(await state()).toMatchObject({ state: "waiting", why: "permission", permission: "missing" }), { timeout: 5000 });
    expect([(await call("GET", "/api/tray-status")).data.capture, await permission()]).toMatchObject(["waiting", { level: "on", since: expect.any(String) }]);
    expect((await call("POST", "/api/capture/permission", { ask: true }, {})).status).toBe(403);
    expect((await call("POST", "/api/capture/permission", { ask: true })).data.capture.permission).toBe("allowed");
    await vi.waitFor(async () => expect((await state()).state).toBe("recording"), { timeout: 5000 });
    await vi.waitFor(async () => expect((await call("GET", "/api/timeline")).data.frames.length).toBeGreaterThan(0), { timeout: 5000 });
    const { frames } = (await call("GET", "/api/timeline")).data;
    expect(frames[0]).toMatchObject({ app: "Fixture editor", title: "Invented window", picture: expect.any(String) });
    expect((await call("GET", `/api/timeline/picture/${frames[0].picture}`)).data.dataUrl).toMatch(/^data:image\/heic;base64,/);
    expect((await call("POST", "/api/search", { query: "예산안" })).data.hits[0].recordId).toBe(frames[0].id);
    expect((await call("GET", "/api/tray-status")).data.capture).toBe("recording");

    expect((await call("PATCH", "/api/capture", { paused: true })).data.capture.state).toBe("paused");
    const count = ctx.db.countRecords({ type: "capture" });
    await new Promise((done) => setTimeout(done, 1300));
    expect(ctx.db.countRecords({ type: "capture" })).toBe(count);
    // A pause stays over a restart, and going on does too.
    await shut(); await open();
    expect((await state()).state).toBe("paused");
    await call("PATCH", "/api/capture", { paused: false });
    await vi.waitFor(async () => expect(ctx.db.countRecords({ type: "capture" })).toBeGreaterThan(count), { timeout: 5000 });
    await shut(); await open();
    // Any request, and the start of the app, has it follow the choice.
    await vi.waitFor(async () => expect((await state()).state).toBe("recording"), { timeout: 5000 });

    // What the page about permissions takes back is off, and a setting alone brings nothing back.
    const item = await permission();
    expect((await call("POST", "/api/permissions/revoke", { items: [{ id: item.id, revision: item.revision }] })).status).toBe(200);
    await call("PATCH", "/api/settings", { connections: { repriseCaptureEnabled: true } });
    expect([(await state()).state, mayCapture(ctx.db), await permission()]).toEqual(["off", false, undefined]);
    // The menu bar cannot switch it on.
    expect((await call("PATCH", "/api/capture", { paused: false })).data.capture.state).toBe("off");
    expect(captureChoice(ctx.db).on).toBe(false);
  }, 40_000);
});
