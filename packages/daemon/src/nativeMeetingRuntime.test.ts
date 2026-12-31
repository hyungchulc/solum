import http from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { beginIncognito, chooseMeetings, endIncognito, meetingChoice, OneDb, Recordings, updateSettings } from "@solum/core";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { CallSound } from "./callSound.js";
import { meetingHelper } from "./nativeMeeting.testPrograms.js";
import { NativeMeetingOwner } from "./nativeMeetingOwner.js";
import { NativeMeetingRuntime } from "./nativeMeetingRuntime.js";

const ZOOM = "us.zoom.xos", STALE = "Stale call: it is over, or it was decided already.";
let root: string, workspaceDir: string, helper: ReturnType<typeof meetingHelper>;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "solum-meeting-runtime-")); workspaceDir = join(root, "workspace");
  mkdirSync(join(root, "fixture")); helper = meetingHelper(join(root, "fixture"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const pcm = (samples: number, value: number) => { const out = Buffer.alloc(samples * 2); for (let i = 0; i < samples; i++) out.writeInt16LE(value, i * 2); return out; };
const values = (bytes: Uint8Array) => [...new Int16Array(new Uint8Array(bytes).buffer)];

describe("noticing a call", () => {
  let db: OneDb, runtime: NativeMeetingRuntime, timer: { ms: number; run: () => void } | undefined, now = 0;
  const clock = {
    after: (ms: number, run: () => void) => { timer = { ms, run }; return timer as unknown as ReturnType<typeof setTimeout>; },
    cancel: (one: ReturnType<typeof setTimeout>) => { if (timer as unknown === one) timer = undefined; }, now: () => now,
  };
  const next = async () => { const { ms, run } = timer!; timer = undefined; now += ms; run(); await vi.waitFor(() => expect(timer).toBeDefined(), { timeout: 5000 }); return ms; };
  const pass = async (looks: number) => { for (let i = 0; i < looks; i++) await next(); return runtime.status().call; };
  const begin = () => { runtime = new NativeMeetingRuntime(db, clock); runtime.attach(() => new NativeMeetingOwner(helper.launch)); };
  beforeEach(() => { timer = undefined; now = 1000; db = new OneDb({ workspaceDir }); begin(); });
  afterEach(() => { runtime.close(); db.close(); });

  it("starts no helper before the user wants it, and ends it when they do not any more", async () => {
    helper.put({ using: [ZOOM] }); runtime.follow();
    expect([timer, helper.log(), runtime.status()]).toEqual([undefined, [], { supported: true, notice: false, own: [], others: false, permission: "unknown" }]);
    chooseMeetings(db, { notice: true }); runtime.follow();
    expect(await pass(4)).toBeUndefined();
    expect(await pass(1)).toEqual({ id: expect.any(String), app: "Zoom", state: "ask" });
    expect(helper.log()).toEqual(["start"]);
    chooseMeetings(db, { notice: false }); runtime.follow();
    expect([timer, runtime.status().call]).toEqual([undefined, undefined]);
  });

  it("holds a Not now until the call is over, and offers the next one", async () => {
    chooseMeetings(db, { notice: true }); runtime.follow(); helper.put({ using: [ZOOM] });
    const { id } = (await pass(6))!;
    expect(runtime.decide(id, "no").call!.state).toBe("taken");
    for (const what of ["no", "record", "own"] as const) expect(() => runtime.decide(id, what)).toThrow(STALE);
    // Also over a locked screen and an incognito session.
    helper.put({ awake: false }); expect(await pass(2)).toBeUndefined();
    helper.put({ awake: true }); expect((await pass(2))!.state).toBe("taken");
    beginIncognito(db, true); expect(await pass(2)).toBeUndefined(); endIncognito(db);
    expect((await pass(6))!).toMatchObject({ id, state: "taken" });
    helper.put({ using: [] }); expect((await pass(9))!).toMatchObject({ id, state: "over" });
    helper.put({ using: [ZOOM] }); const again = (await pass(6))!;
    expect([again.state, again.id !== id]).toEqual(["ask", true]);
  });

  it("lets a recording begin by itself once, only for the named app, and asks again at the moment it begins", async () => {
    chooseMeetings(db, { notice: true }); chooseMeetings(db, { app: "teams", own: true }); runtime.follow(); await next(); helper.put({ using: [ZOOM] });
    const zoom = (await pass(6))!;
    expect(zoom.state).toBe("ask"); expect(() => runtime.decide(zoom.id, "own")).toThrow(STALE);
    chooseMeetings(db, { app: "zoom", own: true });
    expect([runtime.status().call!.state, runtime.mayBegin(zoom.id)]).toEqual(["own", false]);
    runtime.decide(zoom.id, "own");
    expect(runtime.mayBegin(zoom.id)).toBe(true); expect(() => runtime.decide(zoom.id, "own")).toThrow(STALE);
    helper.put({ awake: false }); await next(); expect(runtime.mayBegin(zoom.id)).toBe(false);
    helper.put({ awake: true }); await next(); expect(runtime.mayBegin(zoom.id)).toBe(true);
    updateSettings(db, { privacy: { excludeApps: ["Zoom"] } }); expect([runtime.mayBegin(zoom.id), runtime.status().call]).toEqual([false, undefined]);
    updateSettings(db, { privacy: { excludeApps: [] } }); chooseMeetings(db, { app: "zoom", own: false }); expect(runtime.mayBegin(zoom.id)).toBe(false);
  });

  it("offers nothing to somebody who records already, also not after they have ended it", async () => {
    chooseMeetings(db, { notice: true }); runtime.follow(); helper.put({ using: [ZOOM] });
    const recordings = new Recordings(db), { lease } = recordings.start("By hand");
    expect((await pass(6))!.state).toBe("taken");
    recordings.stop(lease); expect((await pass(2))!.state).toBe("taken");
  });

  it("keeps a call over a helper that ended once, and not over one that stays away", async () => {
    chooseMeetings(db, { notice: true }); runtime.follow(); helper.put({ using: [ZOOM] });
    const { id } = (await pass(6))!; runtime.decide(id, "record");
    helper.put({ fault: "dead" }); expect(await pass(1)).toMatchObject({ id, state: "taken" });
    helper.put({ fault: "" }); expect(await pass(1)).toMatchObject({ id, state: "taken" });
    helper.put({ fault: "dead" }); expect(await pass(4)).toBeUndefined();
  });

  it("says when the helper does not answer or this macOS cannot tell, and goes on by itself", async () => {
    chooseMeetings(db, { notice: true }); runtime.follow(); helper.put({ fault: "dead", using: [ZOOM] });
    await next(); expect([runtime.status().problem, timer!.ms]).toEqual(["helper", 3000]);
    await next(); expect([runtime.status().problem, timer!.ms]).toEqual(["helper", 15_000]);
    helper.put({ fault: "noise" }); await next(); expect(runtime.status().problem).toBe("helper");
    helper.put({ fault: "ungranted" }); await next(); expect(runtime.status().problem).toBe("helper");
    helper.put({ fault: "", known: false }); await next(); expect([runtime.status().problem, runtime.status().call]).toEqual(["system", undefined]);
    helper.put({ known: true }); expect((await pass(6))!.state).toBe("ask"); expect(runtime.status().problem).toBeUndefined();
  });

  it("only offers a call that was there before solumd started, also when its recording was ended by the user", async () => {
    chooseMeetings(db, { notice: true }); chooseMeetings(db, { app: "zoom", own: true }); runtime.follow(); await next(); helper.put({ using: [ZOOM] });
    const { id, state } = (await pass(6))!; expect(state).toBe("own"); runtime.decide(id, "own");
    const recordings = new Recordings(db), { lease } = recordings.start("By itself"); recordings.stop(lease); runtime.quiet(lease);
    expect([runtime.mayBegin(id), (await pass(2))!.state]).toEqual([false, "taken"]);
    runtime.close(); begin(); runtime.follow();
    const again = (await pass(8))!; expect(again.state).toBe("ask"); expect(() => runtime.decide(again.id, "own")).toThrow(STALE);
  });

  it("does not begin by itself again after a mute when the user has said no or has ended the recording", async () => {
    const mute = async () => { helper.put({ using: [] }); await pass(9); helper.put({ using: [ZOOM] }); return (await pass(6))!; };
    chooseMeetings(db, { notice: true }); chooseMeetings(db, { app: "zoom", own: true }); runtime.follow(); await next(); helper.put({ using: [ZOOM] });
    const first = (await pass(6))!; expect(first.state).toBe("own"); runtime.decide(first.id, "no");
    const second = await mute(); expect([second.id !== first.id, second.state]).toEqual([true, "ask"]);
    // Yes this time, and then Stop, also when that was pressed in another window.
    runtime.decide(second.id, "record"); const recordings = new Recordings(db), { record } = recordings.start("Asked"); recordings.end(record.id); runtime.quiet();
    expect((await mute()).state).toBe("ask");
  });

  it("neither notices nor hears an app that is excluded by the name that macOS shows, or that has none there", async () => {
    chooseMeetings(db, { notice: true }); chooseMeetings(db, { others: true }); chooseMeetings(db, { app: "zoom", own: true });
    updateSettings(db, { privacy: { excludeApps: ["zoom.us"] } }); helper.put({ using: [ZOOM + ".helper"], names: { [ZOOM]: "zoom.us" } }); runtime.follow();
    expect(await pass(7)).toBeUndefined();
    const { lease } = new Recordings(db).start("By hand"); expect(runtime.hear(lease)).toBe(true); await next(); await next();
    expect([runtime.othersOf(lease), helper.log().filter((line) => line.startsWith("listen"))]).toEqual([{ state: "waiting" }, []]);
    updateSettings(db, { privacy: { excludeApps: [] } }); await next(); expect(runtime.othersOf(lease)).toMatchObject({ state: "on", app: "Zoom" });
    // In the middle, too.
    updateSettings(db, { privacy: { excludeApps: ["zoom.us"] } }); const { run } = timer!; timer = undefined; run();
    await vi.waitFor(() => expect(runtime.othersOf(lease)).toEqual({ state: "off" }));
    runtime.close(); updateSettings(db, { privacy: { excludeApps: [] } });
    helper.put({ names: { [ZOOM]: "", "us.zoom.ZoomClips": "", "us.zoom.CptHost": "" } }); begin(); runtime.follow(); expect(await pass(7)).toBeUndefined();
  });

  it("knows an excluded app by its name in another writing", async () => {
    const KAKAO = "com.kakao.KakaoTalkMac";
    chooseMeetings(db, { notice: true }); chooseMeetings(db, { app: "kakaotalk", own: true });
    updateSettings(db, { privacy: { excludeApps: ["카카오톡"] } }); helper.put({ using: [KAKAO], names: { [KAKAO]: "카카오톡" } }); runtime.follow();
    expect(await pass(7)).toBeUndefined();
    updateSettings(db, { privacy: { excludeApps: ["다른 앱"] } }); expect((await pass(7))!.state).toBe("own");
  });

  it("hears the app of the call that the user has said yes to, and stops when the window is gone", async () => {
    const DISCORD = "com.hnc.Discord";
    chooseMeetings(db, { notice: true }); chooseMeetings(db, { others: true }); runtime.follow(); helper.put({ using: [DISCORD] });
    const { id } = (await pass(6))!; runtime.decide(id, "record");
    // Zoom comes first in the list. The microphone of Discord is away for a moment.
    helper.put({ using: [ZOOM] }); const { lease } = new Recordings(db).start("Discord"); runtime.hear(lease); await next();
    expect(runtime.othersOf(lease)).toEqual({ state: "waiting" });
    helper.put({ using: [ZOOM, DISCORD] }); await next();
    expect([runtime.othersOf(lease), helper.log().filter((line) => line.startsWith("listen"))]).toMatchObject([{ state: "on", app: "Discord" }, [`listen ${DISCORD}`]]);
    await next(); expect(runtime.othersOf(lease)!.state).toBe("on");
    db.sqlite.prepare("UPDATE recordings SET heard_at = ?").run(new Date(Date.now() - 61_000).toISOString());
    const { run } = timer!; timer = undefined; run(); await vi.waitFor(() => expect(runtime.othersOf(lease)).toEqual({ state: "off" }));
  });
});

describe("the sound of the others under the microphone", () => {
  const mic = (samples: number) => new Uint8Array(pcm(samples, 10));
  it("is put where it was said, and only once", () => {
    let now = 1000; const sound = new CallSound(() => now);
    expect(values(sound.mix(mic(4), now))).toEqual([10, 10, 10, 10]);
    // It began half way through the first second.
    now = 2000; sound.add(0, pcm(8000, 100));
    const first = values(sound.mix(mic(16_000), 2000)); expect([first[7999], first[8000], first[15_999]]).toEqual([10, 110, 110]);
    // The same again when the recording did not get it, and then what follows.
    expect(values(sound.mix(mic(16_000), 2000))).toEqual(first); sound.kept();
    now = 3000; sound.add(8000, pcm(16_000, 200));
    // The request came a little late, which moves nothing.
    expect(new Set(values(sound.mix(mic(16_000), 3100)))).toEqual(new Set([210])); sound.kept();
    // A pause of ten seconds: what was said in it is not in the recording.
    now = 13_000; sound.add(24_000, pcm(160_000, 300)); now = 14_000; sound.add(184_000, pcm(16_000, 400));
    expect(new Set(values(sound.mix(mic(16_000), 14_000)))).toEqual(new Set([410]));
  });
  it("never gets louder than a sample can be, and knows silence", () => {
    const sound = new CallSound(() => 1000); sound.add(0, pcm(160, 0)); expect(sound.heard).toBe(false);
    sound.add(160, pcm(160, 32_000)); expect(sound.heard).toBe(true);
    expect(Math.max(...values(sound.mix(new Uint8Array(pcm(320, 30_000)), 1000)))).toBe(32_767);
    for (const [at, bytes] of [[-1, pcm(2, 5)], [1.5, pcm(2, 5)], [0, Buffer.alloc(3)], [0, Buffer.alloc(0)]] as const) sound.add(at, bytes);
  });
  it("waits a little for sound that is late, and not for sound that does not come", async () => {
    const sound = new CallSound(); let before = performance.now();
    await sound.until(performance.now() + 5000); expect(performance.now() - before).toBeLessThan(100);
    sound.add(0, pcm(1600, 5)); before = performance.now();
    setTimeout(() => sound.add(1600, pcm(16_000, 5)), 100);
    await sound.until(before + 50); expect(performance.now() - before).toBeLessThan(500);
    before = performance.now(); await sound.until(before + 60_000); expect(performance.now() - before).toBeLessThan(1500);
    sound.over = true; before = performance.now(); await sound.until(before + 60_000); expect(performance.now() - before).toBeLessThan(100);
  });
});

describe("over HTTP", () => {
  let ctx: SolumContext, server: http.Server, base: string;
  const ASKED = { "X-Solum-Request": "1" }, LEASE = "lease-of-this-window-0001";
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = ASKED) => {
    const response = await fetch(base + path, { method, headers: { ...(body !== undefined && { "Content-Type": "application/json" }), ...headers }, ...(body !== undefined && { body: JSON.stringify(body) }) });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: response.status, data: (await response.json()) as any };
  };
  beforeEach(async () => {
    ctx = await createSolumContext({ workspaceDir, port: 0 });
    server = createSolumServer(ctx);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterEach(async () => { ctx.nativeMeetingRuntime!.close(); server.closeAllConnections(); await new Promise((done) => server.close(done)); ctx.db.close(); });
  const attach = () => ctx.nativeMeetingRuntime!.attach(() => new NativeMeetingOwner(helper.launch));
  const watch = (body: object, headers?: Record<string, string>) => call("PATCH", "/api/meetings/watch", body, headers);
  const add = (offset: number, bytes: Buffer, more = {}) => call("POST", "/api/recording/audio", { lease: LEASE, offset, contentBase64: bytes.toString("base64"), ...more });
  const rest = (ms: number) => new Promise((done) => setTimeout(done, ms));

  it("takes a yes only from the app, one at a time, and only where the helper is", async () => {
    expect((await watch({ notice: true })).status).toBe(409);
    expect((await call("GET", "/api/meetings/watch")).data.meetings).toMatchObject({ supported: false, notice: false });
    attach();
    expect((await watch({ notice: true }, {})).status).toBe(403);
    for (const body of [{}, { notice: true, others: true }, { app: "zoom" }, { own: true }, { app: "chrome", own: true }]) expect((await watch(body)).status).toBe(400);
    expect((await watch({ notice: true })).data.meetings).toMatchObject({ supported: true, notice: true, own: [], others: false });
    expect((await watch({ app: "zoom", own: true })).data.meetings.own).toEqual(["zoom"]);
    helper.put({ allowed: false, answer: true });
    expect((await call("POST", "/api/meetings/watch/permission", { ask: true }, {})).status).toBe(403);
    expect((await call("POST", "/api/meetings/watch/permission", { ask: false })).data.meetings.permission).toBe("missing");
    expect((await call("POST", "/api/meetings/watch/permission", { ask: true })).data.meetings.permission).toBe("allowed");
    expect((await call("POST", "/api/meetings/watch/call", { id: "x", what: "record" }, {})).status).toBe(403);
    expect((await call("POST", "/api/meetings/watch/call", { id: "x", what: "record" })).status).toBe(409);
    expect((await call("POST", "/api/recording", { title: "By itself", lease: LEASE, own: "x" })).status).toBe(409);
    expect(new Recordings(ctx.db).state()).toBeNull();
    // The page about permissions names both, and takes back one of them.
    await watch({ others: true });
    const kinds = async () => (await call("GET", "/api/permissions")).data.permissions.filter(({ kind }: { kind: string }) => kind === "meetings");
    const [notice, sound] = await kinds();
    expect([notice, sound]).toMatchObject([{ id: "meetings:notice", name: "Zoom", level: "free" }, { id: "meetings:others", level: "on" }]);
    await call("POST", "/api/permissions/revoke", { items: [{ id: notice.id, revision: notice.revision }] });
    expect(meetingChoice(ctx.db)).toEqual({ notice: false, own: [], others: true });
    await call("POST", "/api/permissions/revoke", { items: [{ id: sound.id, revision: sound.revision }] });
    expect([meetingChoice(ctx.db).others, await kinds()]).toEqual([false, []]);
  }, 20_000);

  it("puts the sound of the call app under the microphone, takes the same piece again, and says what is heard", async () => {
    attach(); await watch({ others: true }); helper.put({ using: [ZOOM + ".helper"], level: 1000 });
    const began = (await call("POST", "/api/recording", { title: "Weekly", lease: LEASE })).data;
    expect(began.others).toBe(true);
    await vi.waitFor(() => expect(helper.log().some((line) => line.startsWith(`listen ${ZOOM}`))).toBe(true), { timeout: 5000 });
    await rest(700);
    const piece = pcm(8000, 10), first = await add(0, piece, { others: true });
    expect(first.data).toMatchObject({ bytes: 16_000, others: { state: "on", app: "Zoom", heard: true } });
    // The answer was lost.
    expect((await add(0, piece, { others: true })).data.bytes).toBe(16_000);
    await rest(500); expect((await add(16_000, piece, { others: true })).data.bytes).toBe(32_000);
    // The app is excluded in the middle: the microphone goes on alone, and it stays so.
    await call("PATCH", "/api/settings", { privacy: { excludeApps: ["Zoom"] } });
    await vi.waitFor(async () => expect((await add(32_000, Buffer.alloc(0), { others: true })).data.others).toEqual({ state: "off" }), { timeout: 5000 });
    await call("PATCH", "/api/settings", { privacy: { excludeApps: [] } });
    const { record } = (await call("POST", "/api/recording/end", { lease: LEASE })).data;
    const sound = values(readFileSync(join(workspaceDir, record.attachments[0].relativePath)).subarray(44));
    expect([sound.length, new Set(sound)]).toEqual([16_000, new Set([1010])]);
    expect(helper.log().filter((line) => line === "start")).toHaveLength(1);
  }, 20_000);

  it("is only the microphone without the yes, without the permission, or while Solum is incognito", async () => {
    attach(); helper.put({ using: [ZOOM] });
    expect((await call("POST", "/api/recording", { title: "Alone", lease: LEASE })).data.others).toBe(false);
    expect([(await add(0, pcm(1600, 10))).data, helper.log()]).toEqual([{ bytes: 3200 }, []]);
    // Without that yes, other sound at a place that is kept is still refused.
    expect((await add(0, pcm(1600, 11))).status).toBe(409);
    await call("POST", "/api/recording/end", { lease: LEASE });
    await watch({ others: true }); helper.put({ allowed: false });
    expect((await call("POST", "/api/recording", { title: "No permission", lease: LEASE })).data.others).toBe(true);
    await vi.waitFor(async () => expect((await add(0, Buffer.alloc(0))).data.others).toEqual({ state: "off" }), { timeout: 5000 });
    expect(helper.log().filter((line) => line !== "start")).toEqual([]);
    await call("POST", "/api/recording/end", { lease: LEASE });
    expect(ctx.nativeMeetingRuntime!.othersOf(LEASE)).toBeUndefined();
  }, 20_000);

  it("ends the helper with the recording, and when the screen is locked the microphone goes on alone", async () => {
    attach(); await watch({ others: true }); helper.put({ using: [ZOOM] });
    await call("POST", "/api/recording", { title: "Locked", lease: LEASE });
    await vi.waitFor(async () => expect((await add(0, Buffer.alloc(0))).data.others.state).toBe("on"), { timeout: 5000 });
    helper.put({ gone: true });
    await vi.waitFor(async () => expect((await add(0, Buffer.alloc(0))).data.others).toEqual({ state: "off" }), { timeout: 5000 });
    expect((await add(0, pcm(1600, 10), { others: true })).data.bytes).toBe(3200);
    await watch({ others: false }); expect(ctx.nativeMeetingRuntime!.othersOf(LEASE)).toBeUndefined();
    // Nothing is left that knows of a mix, but the window does.
    expect((await add(0, pcm(1600, 10), { others: true })).data.bytes).toBe(3200);
  }, 20_000);
});
