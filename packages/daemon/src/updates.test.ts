import { spawn } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { beginIncognito, compareVersions, endIncognito, listBackups, Recordings, sha256Hex, updateSettings, type UpdateRelease, type UpdateFetch } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { surroundings } from "../../../scripts/testing/stoppable.mjs";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { VERSION } from "./version.js";

const PLACE = "https://updates.example/solum/", keys = generateKeyPairSync("ed25519"), others = generateKeyPairSync("ed25519");
const publicKey = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
const bytes = Buffer.from("the new app ".repeat(3000)), sha256 = sha256Hex(bytes);

let home: string, workspace: string, ctx: SolumContext, server: http.Server, place: http.Server, version: string;
/** What the place for updates has, and who asked for what. `hold` keeps the file from ending. */
let feeds: Record<string, string>, asked: string[], hold: http.ServerResponse[] | undefined;

const release = (more: Partial<UpdateRelease> = {}): UpdateRelease => ({
  version: "1.5.0", notes: "Faster search.", notesIn: { ko: "더 빠른 검색" }, publishedAt: "2026-12-31T00:00:00Z",
  files: [{ platform: "darwin-arm64", url: `${PLACE}1.5.0.zip`, sha256, size: bytes.byteLength }], ...more,
});
const feed = (more: Partial<UpdateRelease> = {}, by = keys.privateKey) => {
  const payload = Buffer.from(JSON.stringify(release(more)));
  return JSON.stringify({ format: "solum-update", payload: payload.toString("base64"), signature: sign(null, payload, by).toString("base64") });
};
const fetcher: UpdateFetch = (url, init) => {
  if (!url.startsWith(PLACE)) throw new Error(`Another address was asked: ${url}`);
  return fetch(`http://127.0.0.1:${(place.address() as AddressInfo).port}/${url.slice(PLACE.length)}`, init);
};

async function open(source = { address: PLACE, publicKey }, platform = "darwin-arm64") {
  ctx = await createSolumContext({ workspaceDir: workspace, port: 0, updates: { source, fetcher, version, platform } });
  ctx.updates.own();
  server = createSolumServer(ctx);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
}
async function shut() {
  await ctx.updates.close();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  ctx.db.close();
}
const again = async (...of: Parameters<typeof open>) => { await shut(); await open(...of); };

beforeEach(async () => {
  home = await realpath(await mkdtemp(path.join(os.tmpdir(), "solum-app-updates-")));
  workspace = path.join(home, "workspace");
  vi.stubEnv("HOME", home);
  [feeds, asked, hold, version] = [{ "stable.json": feed() }, [], undefined, "1.4.0"];
  place = http.createServer((req, res) => {
    const name = req.url!.slice(1);
    asked.push(name);
    if (!name.endsWith(".zip")) return name in feeds ? res.end(feeds[name]) : res.writeHead(404).end();
    if (!hold) return res.end(bytes);
    res.write(bytes.subarray(0, 1000));
    hold.push(res);
  });
  await new Promise<void>((done) => place.listen(0, "127.0.0.1", done));
  await open();
});
afterEach(async () => {
  await shut();
  place.closeAllConnections();
  await new Promise((done) => place.close(done));
  vi.unstubAllEnvs();
  vi.useRealTimers();
  await rm(home, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: object, headers: Record<string, string> = { "X-Solum-Request": "1" }) {
  const answer = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/updates${route}`, { method, headers: { "Content-Type": "application/json", ...headers }, ...(body && { body: JSON.stringify(body) }) });
  return { status: answer.status, body: await answer.json() as any };
}
const view = async () => (await call("GET", "")).body;
const until = (phase: string) => vi.waitFor(async () => expect((await view()).phase).toBe(phase));
const wish = { version: "1.5.0", microphone: false };
const get = async () => { await call("POST", "/check"); await call("POST", "/download", { version: "1.5.0" }); await until("ready"); };
const files = () => readdir(path.join(workspace, "updates")).catch(() => []);

describe("a build without a place for updates", () => {
  it("says so, and asks nobody", async () => {
    await again({ address: "", publicKey: "" });
    expect(await view()).toEqual({ version: "1.4.0", offered: false, channel: "stable", phase: "idle" });
    const { status, body } = await call("POST", "/check");
    expect(status).toBeGreaterThanOrEqual(400);
    expect(body.error).toContain("no place for them is set");
    expect(asked).toEqual([]);
  });

  it("is what this one is, as long as the owner has given no address and no key", async () => {
    await shut();
    ctx = await createSolumContext({ workspaceDir: workspace, port: 0 });
    ctx.updates.own();
    server = createSolumServer(ctx);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { UPDATE_SOURCE } = await import("@solum/core");
    expect(await view()).toMatchObject({ version: VERSION, offered: !!UPDATE_SOURCE.address });
  });
});

describe("a look for a newer version", () => {
  it("is made after a press, and tells what is new and how large it is", async () => {
    expect(asked).toEqual([]);
    const { body } = await call("POST", "/check");
    expect(body).toMatchObject({ offered: true, phase: "idle", found: { version: "1.5.0", notes: "Faster search.", notesIn: { ko: "더 빠른 검색" }, bytes: bytes.byteLength } });
    expect(asked).toEqual(["stable.json"]);
  });

  it("is only for the window of the app", async () => {
    for (const [method, route] of [["POST", "/check"], ["POST", "/download"], ["DELETE", "/download"], ["POST", "/prepare"], ["POST", "/go"], ["POST", "/seen"]]) {
      expect((await call(method!, route!, method === "POST" ? wish : undefined, {})).status).toBe(403);
    }
    expect(asked).toEqual([]);
  });

  it("finds nothing when there is nothing newer, and offers no file where the release has none", async () => {
    feeds["stable.json"] = feed({ version: "1.4.0" });
    expect((await call("POST", "/check")).body.found).toBeUndefined();
    await again(undefined, "linux-x64");
    feeds["stable.json"] = feed();
    const { found } = (await call("POST", "/check")).body;
    expect(found.version).toBe("1.5.0");
    expect(found).not.toHaveProperty("bytes");
    expect((await call("POST", "/download", { version: "1.5.0" })).body.error).toContain("not there any more");
  });

  it("sends whoever has a package of Linux to the page of the version, and never to another kind of package", async () => {
    const pack = (kind: "deb" | "rpm") => ({ ...release().files[0]!, platform: "linux-x64" as const, package: kind, url: `https://elsewhere.example/solum.${kind}` });
    feeds["stable.json"] = feed({ page: "https://elsewhere.example/1.5.0", files: [release().files[0]!, pack("rpm")] });
    await shut();
    for (const [kind, page] of [["rpm", "https://elsewhere.example/1.5.0"], ["deb", undefined]] as const) {
      ctx = await createSolumContext({ workspaceDir: workspace, port: 0, updates: { source: { address: PLACE, publicKey }, fetcher, version, platform: "linux-x64", package: kind } });
      ctx.updates.own();
      server = createSolumServer(ctx);
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      const { found } = (await call("POST", "/check")).body;
      expect(found?.page).toBe(page);
      expect(found?.bytes).toBeUndefined();
      if (kind === "rpm") await shut();
    }
    expect((await view()).found).toBeUndefined();
    expect((await call("POST", "/download", { version: "1.5.0" })).body.error).toContain("not there any more");
    expect(asked).toEqual(["stable.json", "stable.json"]);
  });

  it("believes only the key of the build, the channel that was asked for, and files at the same host", async () => {
    feeds["stable.json"] = feed({}, others.privateKey);
    expect((await call("POST", "/check")).body.error).toContain("not signed by the maker of Solum");
    feeds["stable.json"] = feed({ channel: "beta" });
    expect((await call("POST", "/check")).body.error).toContain("did not answer as expected");
    feeds["stable.json"] = feed({ files: [{ ...release().files[0]!, url: "https://other.example/1.5.0.zip" }] });
    expect((await call("POST", "/check")).body.error).toContain("did not answer as expected");
    expect((await view()).found).toBeUndefined();
  });

  it("asks for the other list once the user wants beta versions, and forgets what the first one had", async () => {
    await call("POST", "/check");
    updateSettings(ctx.db, { general: { updateChannel: "beta" } });
    expect((await view()).found).toBeUndefined();
    feeds["beta.json"] = feed({ version: "1.6.0", channel: "beta" });
    expect((await call("POST", "/check")).body.found.version).toBe("1.6.0");
    expect(asked).toEqual(["stable.json", "beta.json"]);
  });

  it("does not take an old list for a new one, also after a restart", async () => {
    feeds["stable.json"] = feed({ version: "1.6.0" });
    await call("POST", "/check");
    await again();
    feeds["stable.json"] = feed({ version: "1.5.0" });
    expect((await call("POST", "/check")).body.error).toContain("older version than before");
  });

  it("says why when nobody is there", async () => {
    delete feeds["stable.json"];
    expect((await call("POST", "/check")).body).toMatchObject({ text: { key: "The place for updates did not answer as expected. Try again later." } });
    expect((await view()).phase).toBe("idle");
  });

  it("comes by itself only once the user has switched it on, once a day, and never in incognito", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"], shouldAdvanceTime: true });
    const looks = vi.spyOn(ctx.updates, "check").mockImplementation(async () => { (ctx.updates as any).stored.triedAt = new Date().toISOString(); return ctx.updates.view(); });
    ctx.updates.start();
    await vi.advanceTimersByTimeAsync(3 * 3600_000);
    expect(looks).not.toHaveBeenCalled();
    updateSettings(ctx.db, { general: { updateCheck: true } });
    beginIncognito(ctx.db, true);
    await vi.advanceTimersByTimeAsync(3600_000);
    expect(looks).not.toHaveBeenCalled();
    endIncognito(ctx.db);
    await vi.advanceTimersByTimeAsync(20 * 3600_000);
    expect(looks).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(24 * 3600_000);
    expect(looks).toHaveBeenCalledTimes(2);
  });

  it("leaves nothing on the disk in incognito", async () => {
    beginIncognito(ctx.db, true);
    expect((await call("POST", "/check")).body.found.version).toBe("1.5.0");
    expect(await files()).toEqual([]);
  });
});

describe("the download", () => {
  it("is there when it is whole, stays over a restart, and goes when it is no news any more", async () => {
    await get();
    expect(await readFile(path.join(workspace, "updates/Solum-1.5.0.zip"))).toEqual(bytes);
    await again();
    expect(await view()).toMatchObject({ phase: "ready", found: { version: "1.5.0" } });
    version = "1.5.0";
    await again();
    expect(await files()).toEqual(["state.json"]);
  });

  it("can be stopped, and leaves nothing half made, also when solumd is ended in the middle", async () => {
    hold = [];
    await call("POST", "/check");
    await call("POST", "/download", { version: "1.5.0" });
    await vi.waitFor(async () => expect(await view()).toMatchObject({ phase: "downloading", doneBytes: 1000 }));
    expect((await call("DELETE", "/download")).body).toMatchObject({ phase: "idle", found: { version: "1.5.0" } });
    expect(await files()).toEqual(["state.json"]);
    await writeFile(path.join(workspace, "updates/Solum-1.5.0.zip.partial"), "half");
    await again();
    expect(await files()).toEqual(["state.json"]);
  });

  it("is not touched by another program with the same workspace, such as the \"solum-mcp\" of an agent", async () => {
    hold = [];
    await call("POST", "/check");
    await call("POST", "/download", { version: "1.5.0" });
    await vi.waitFor(async () => expect(await view()).toMatchObject({ phase: "downloading", doneBytes: 1000 }));
    const before = await readFile(path.join(workspace, "updates/state.json"), "utf8");
    const other = await createSolumContext({ workspaceDir: workspace, port: 0, updates: { source: { address: PLACE, publicKey }, fetcher, version, platform: "darwin-arm64" } });
    try {
      expect((await files()).sort()).toEqual(["Solum-1.5.0.zip.partial", "state.json"]);
      // Nothing in it leads there, and nothing in it may.
      expect(() => other.updates.seen()).toThrow();
      await expect(other.updates.check()).rejects.toThrow();
      await expect(other.updates.download("1.5.0")).rejects.toThrow();
      expect(await readFile(path.join(workspace, "updates/state.json"), "utf8")).toBe(before);
    } finally {
      await other.updates.close();
      other.db.close();
    }
    for (const answer of hold) answer.end(bytes.subarray(1000));
    await until("ready");
    expect((await view()).problem).toBeUndefined();
    expect(await readFile(path.join(workspace, "updates/Solum-1.5.0.zip"))).toEqual(bytes);
  });

  it("tells what went wrong, and can be tried again", async () => {
    feeds["stable.json"] = feed({ files: [{ ...release().files[0]!, sha256: "0".repeat(64) }] });
    await call("POST", "/check");
    await call("POST", "/download", { version: "1.5.0" });
    await vi.waitFor(async () => expect((await view()).problem?.error).toContain("not the one that was announced"));
    expect(await view()).toMatchObject({ phase: "idle", found: { version: "1.5.0" } });
    feeds["stable.json"] = feed();
    await get();
    expect((await view()).problem).toBeUndefined();
  });

  it("does not begin when there is no room for it", async () => {
    await shut();
    ctx = await createSolumContext({ workspaceDir: workspace, port: 0, readRoom: async () => ({ free: 1000, total: 1e12 }), updates: { source: { address: PLACE, publicKey }, fetcher, version, platform: "darwin-arm64" } });
    ctx.updates.own();
    server = createSolumServer(ctx);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    await call("POST", "/check");
    await call("POST", "/download", { version: "1.5.0" });
    await vi.waitFor(async () => expect((await view()).problem?.error).toContain("are free"));
    expect(asked).toEqual(["stable.json"]);
  });

  it("is dropped when a still newer version is there", async () => {
    await get();
    feeds["stable.json"] = feed({ version: "1.6.0" });
    expect((await call("POST", "/check")).body).toMatchObject({ phase: "idle", found: { version: "1.6.0" } });
    expect(await files()).toEqual(["state.json"]);
  });
});

describe("an install", () => {
  beforeEach(async () => { await mkdir(path.join(home, "backups")); updateSettings(ctx.db, { advanced: { backupDir: path.join(home, "backups") } }); await get(); });

  it("makes a backup first, and then says what the app needs to know", async () => {
    const { body } = await call("POST", "/prepare", wish), [made] = await listBackups(ctx.db, path.join(home, "backups"));
    expect(body).toEqual({ ready: { version: "1.5.0", sha256, size: bytes.byteLength, dataFormat: 1, backup: made!.name } });
    expect((await call("POST", "/go", wish)).body).toEqual({ waits: [] });
  });

  it("asks for a folder for backups when there is none, and goes without one only when the user says so", async () => {
    updateSettings(ctx.db, { advanced: { backupDir: "" } });
    expect((await call("POST", "/prepare", wish)).body).toEqual({ needsBackupFolder: true });
    expect((await call("POST", "/prepare", { ...wish, withoutBackup: true })).body.ready).not.toHaveProperty("backup");
    updateSettings(ctx.db, { advanced: { backupDir: path.join(home, "gone/away") } });
    expect((await call("POST", "/prepare", wish)).body.error).toContain("folder for backups is not there");
  });

  it("waits for what is running, in both steps", async () => {
    const waits = async () => [(await call("POST", "/prepare", wish)).body.waits, (await call("POST", "/go", wish)).body.waits];
    expect((await call("POST", "/go", { ...wish, microphone: true })).body.waits).toEqual(["recording"]);
    const { record } = new Recordings(ctx.db).start("Meeting");
    expect((await waits())[0]).toContain("recording");
    new Recordings(ctx.db).end(record.id);
    const answer = ctx.live.begin({ kind: "chat", agent: "a", task: "t", status: "running" } as never);
    expect(await waits()).toEqual([["answer"], ["answer"]]);
    ctx.live.drop(answer);
    vi.spyOn(ctx.scheduler, "works", "get").mockReturnValue(true);
    ctx.taskLifecycle = { works: () => true } as never;
    expect(await waits()).toEqual([["job", "task"], ["job", "task"]]);
    vi.restoreAllMocks();
    ctx.taskLifecycle = undefined;
    beginIncognito(ctx.db, true);
    expect(await waits()).toEqual([["incognito"], ["incognito"]]);
    endIncognito(ctx.db);
    expect(await listBackups(ctx.db, path.join(home, "backups"))).toEqual([]);
    const [first, second] = await Promise.all([call("POST", "/prepare", wish), call("POST", "/prepare", wish)]);
    expect([first.body, second.body]).toContainEqual({ waits: ["backup"] });
  });

  it("waits for a recording that is being written down, and for a model that comes for that", async () => {
    const waits = async () => (await call("POST", "/waits", {})).body;
    ctx.nativeSpeech = { running: () => Promise.resolve(), close: async () => {} } as never; expect(await waits()).toEqual({ waits: ["job"] });
    ctx.nativeSpeech = undefined; expect(await waits()).toEqual({ waits: [] });
    ctx.localSpeech = { downloading: true, close: async () => {} } as never; expect(await waits()).toEqual({ waits: ["job"] });
    ctx.localSpeech = undefined;
  });

  it("is refused when the file on the disk was changed, and the file goes", async () => {
    await writeFile(path.join(workspace, "updates/Solum-1.5.0.zip"), Buffer.from(bytes).fill(1, 5, 6));
    expect((await call("POST", "/prepare", wish)).body.error).toContain("not the one that was announced");
    expect(existsSync(path.join(workspace, "updates/Solum-1.5.0.zip"))).toBe(false);
    expect(await listBackups(ctx.db, path.join(home, "backups"))).toEqual([]);
  });

  it("says what is running also when there is no download, for the way back to the version before", async () => {
    expect((await call("POST", "/waits", { microphone: true })).body).toEqual({ waits: ["recording"] });
    expect((await call("POST", "/waits", {})).body).toEqual({ waits: [] });
  });

  it("is only of the version that was shown", async () => {
    expect((await call("POST", "/prepare", { ...wish, version: "1.6.0" })).body.error).toContain("not there any more");
    expect((await call("POST", "/go", { ...wish, version: "1.6.0" })).body.error).toContain("not there any more");
  });

  it("tells once what is new after it, and nothing when the old version runs again", async () => {
    await call("POST", "/go", wish);
    // The app could not put it in place.
    await again();
    expect((await view()).news).toBeUndefined();
    await call("POST", "/go", wish);
    version = "1.5.0";
    await again();
    expect((await view()).news).toMatchObject({ version: "1.5.0", from: "1.4.0", notes: "Faster search.", notesIn: { ko: "더 빠른 검색" } });
    await again();
    expect((await view()).news).toBeDefined();
    expect((await call("POST", "/seen")).body.news).toBeUndefined();
    await again();
    expect((await view()).news).toBeUndefined();
    // Back again: it is still on offer, and the app knows that nobody wants it by itself.
    version = "1.4.0";
    await again();
    expect((await call("POST", "/check")).body.found).toMatchObject({ version: "1.5.0", wentBack: true });
  });

  it("tells what is new also when an agent has started its \"solum-mcp\" before solumd", async () => {
    await call("POST", "/go", wish);
    version = "1.5.0";
    await shut();
    const other = await createSolumContext({ workspaceDir: workspace, port: 0, updates: { source: { address: PLACE, publicKey }, fetcher, version, platform: "darwin-arm64" } });
    await other.updates.close();
    other.db.close();
    expect((await files()).sort()).toEqual(["Solum-1.5.0.zip", "state.json"]);
    await open();
    expect((await view()).news).toMatchObject({ version: "1.5.0", from: "1.4.0" });
  });

  it("starts with a state that somebody has damaged", async () => {
    for (const text of ["{", "[]", "null", '{"ran":"x","ready":{"channel":"stable","feed":"{}"},"offered":{"stable":5},"news":{"version":"1.4.0"}}']) {
      await writeFile(path.join(workspace, "updates/state.json"), text);
      await again();
      expect(await view()).toMatchObject({ phase: "idle", version: "1.4.0" });
    }
    expect(compareVersions(version, "1.5.0")).toBeLessThan(0);
  });
});

it("the solumd that runs takes care of updates, and the \"solum-mcp\" beside it does not", async () => {
  const folder = path.join(home, "real"), state = path.join(folder, "updates/state.json"), tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
  await mkdir(path.dirname(state), { recursive: true });
  await writeFile(state, JSON.stringify({ ran: VERSION, news: { version: VERSION, from: "0.0.1", notes: "Faster search.", publishedAt: "2026-12-31T00:00:00Z" } }));
  const free = http.createServer();
  await new Promise<void>((done) => free.listen(0, "127.0.0.1", done));
  const { port } = free.address() as AddressInfo;
  await new Promise((done) => free.close(done));
  const start = (file: string) => spawn(process.execPath, ["--no-warnings", "--import", tsx, path.join(import.meta.dirname, file)], {
    cwd: home, stdio: ["pipe", "pipe", "inherit"], env: { ...surroundings, HOME: home, USERPROFILE: home, TMPDIR: home, TEMP: home, SOLUM_WORKSPACE_DIR: folder, SOLUM_PORT: String(port), OLLAMA_HOST: "127.0.0.1:1", TSX_DISABLE_CACHE: "1" },
  });
  const solumd = start("server.ts");
  try {
    const seen = async () => ((await (await fetch(`http://127.0.0.1:${port}/api/updates`)).json()) as { news?: { version: string } }).news;
    await vi.waitFor(async () => expect((await seen())?.version).toBe(VERSION), { timeout: 20_000, interval: 100 });
    const before = await readFile(state, "utf8"), agent = start("mcpStdio.ts");
    try {
      const answer = new Promise((done) => agent.stdout.once("data", (part) => done(String(part))));
      agent.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } })}\n`);
      expect(await answer).toContain("solum");
    } finally {
      const ended = new Promise((done) => agent.once("exit", done));
      agent.stdin.end();
      await ended;
    }
    expect(await readFile(state, "utf8")).toBe(before);
  } finally {
    const ended = new Promise((done) => solumd.once("exit", done));
    solumd.kill();
    await ended;
  }
}, 40_000);
