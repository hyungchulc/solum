import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { enterIncognito } from "./incognito.js";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { movieFrameReader } from "./movieFrames.js";

// Only the Mac app has this program.
const it = test.skipIf(process.platform === "win32");

/** A stand-in for the program of the Mac app, with its answers: a length of four bytes, and that many of a JPEG. */
const PROGRAM = `#!${process.execPath}
const fs = require("node:fs");
const [version, what, path, offsets] = JSON.parse(fs.readFileSync(0, "utf8"));
fs.appendFileSync(process.env.PATH && __dirname + "/log", JSON.stringify({ argv: process.argv.slice(2), version, what, offsets, pid: process.pid, env: Object.keys(process.env), mode: fs.statSync(path).mode & 511 }) + "\\n");
const how = fs.readFileSync(__dirname + "/how", "utf8"), there = fs.readFileSync(path, "latin1").slice(12).trim().split(",").map(Number);
const give = (length, body = Buffer.alloc(0)) => { const head = Buffer.alloc(4); head.writeUInt32LE(length); fs.writeSync(1, Buffer.concat([head, body])); };
let given = 0;
for (const offset of offsets) {
  if (how === "stuck" || (how === "hang" && given)) { setInterval(() => {}, 1000); break; }
  if (how === "torn" && given) { give(5000, Buffer.alloc(100)); break; }
  if (how === "huge" && given) { give(0xffffffff); break; }
  if (!there.includes(offset)) { give(0); continue; }
  give(5000, Buffer.concat([Buffer.from([255, 216, 255, offset]), Buffer.alloc(4996, 1)]));
  given++;
}
`;
let dir: string, program: string, movie: string, trusted = true;
const how = (text: string) => writeFileSync(join(dir, "how"), text);
const log = () => readFileSync(join(dir, "log"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { argv: string[]; offsets: number[]; pid: number; env: string[]; mode: number; what: string });
const reader = (patience?: number) => movieFrameReader({ path: program, current: () => trusted }, patience);
const all = async (offsets: number[], patience?: number, signal?: AbortSignal) => {
  const found: (number | null)[] = [];
  for await (const frame of reader(patience)(movie, offsets, signal)) found.push(frame && frame.length === 5000 ? frame[3]! : null);
  return found;
};
const isRunning = (pid: number) => { try { return process.kill(pid, 0); } catch { return false; } };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-movie-frames-"));
  program = join(dir, "program"); movie = join(dir, "m.mp4"); trusted = true;
  writeFileSync(program, PROGRAM); chmodSync(program, 0o700);
  writeFileSync(movie, "\0\0\0\x18ftypiso50,1,2", "latin1");
  how("");
});
afterEach(() => { rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

it("reads frames in their order, and says which are not there", async () => {
  expect(await all([2, 9, 0])).toEqual([2, null, 0]);
  expect(log()).toEqual([expect.objectContaining({ argv: ["movie-frames"], version: 1, what: "movieFrames", offsets: [2, 9, 0], env: expect.not.arrayContaining(["HOME"]) })]);
  // No request gets too long for the program.
  expect(await all(Array.from({ length: 501 }, () => 1))).toEqual(Array(501).fill(1));
  expect(log().slice(1).map(({ offsets }) => offsets.length)).toEqual([500, 1]);
});

it("counts what never came as not read, when the program ends, hangs or answers nonsense, and leaves none running", async () => {
  how("torn");
  expect(await all([0, 1, 2])).toEqual([0, null, null]);
  how("huge");
  expect(await all([0, 1, 2])).toEqual([0, null, null]);
  how("hang");
  expect(await all([0, 1, 2], 1500)).toEqual([0, null, null]);
  const stop = new AbortController(), ended = all([0, 1], 60_000, stop.signal);
  const before = log().length;
  await vi.waitFor(() => expect(log().length).toBe(before + 1), 5000);
  stop.abort();
  await expect(ended).rejects.toThrow("aborted");
  expect(log().filter(({ pid }) => isRunning(pid))).toEqual([]);
  // Somebody who has enough ends it too.
  for await (const frame of reader()(movie, [0, 1])) { expect(frame![3]).toBe(0); break; }
  expect(log().filter(({ pid }) => isRunning(pid))).toEqual([]);
});

it("starts nothing that is not the program of the app any more", async () => {
  trusted = false;
  await expect(all([0])).rejects.toThrow("could not be started");
  expect(existsSync(join(dir, "log"))).toBe(false);
  trusted = true;
  rmSync(program);
  await expect(all([0])).rejects.toThrow("could not be started");
});

it("lets the user see how much it is, and brings no more than that, over HTTP", { timeout: 60_000 }, async () => {
  const root = join(dir, "Reprise"), workspaceDir = join(dir, "workspace");
  mkdirSync(join(root, "archive"), { recursive: true });
  writeFileSync(join(root, "archive", "m.mp4"), readFileSync(movie));
  const library = new DatabaseSync(join(root, "library.sqlite"));
  library.exec("CREATE TABLE moments (id TEXT PRIMARY KEY, timestamp REAL, app_name TEXT, window_title TEXT, text TEXT, kind TEXT, image_path TEXT, video_path TEXT, video_offset REAL)");
  for (const n of [0, 1, 2]) library.prepare("INSERT INTO moments VALUES (?, ?, 'Notes', ?, 'ibis', 'screen', '', 'archive/m.mp4', ?)").run(`m${n}`, Math.floor(Date.now() / 1000) - n, `Ibis ${n}`, n);
  library.close();
  const ctx: SolumContext = await createSolumContext({ workspaceDir, port: 0 }), server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const call = async (method: string, path: string, body?: unknown, asked = true) => {
    const answer = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/reprise/${path}`, {
      method, headers: { "content-type": "application/json", ...(asked && { "X-Solum-Request": "1" }) }, ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return { status: answer.status, data: await answer.json() as Record<string, any> };
  };
  const done = () => vi.waitFor(async () => { const { data } = await call("GET", "import"); expect(data.import.running).toBe(false); return data.import; }, { timeout: 20_000, interval: 30 });
  try {
    const sourcePath = root;
    expect((await call("GET", "frames")).data.frames).toEqual({ left: false, here: false });
    await call("POST", "import", { sourcePath, withFiles: true });
    expect(await done()).toMatchObject({ what: "library", report: { imported: 3, inMovies: 3 } });
    // Anywhere but in the app on a Mac.
    expect((await call("GET", "frames")).data.frames).toEqual({ left: true, here: false });
    expect(await call("POST", "frames/size", { sourcePath })).toMatchObject({ status: 400, data: { error: "Only the Solum app on a Mac can read the movies of Reprise." } });

    ctx.repriseImport.readFramesWith(reader());
    for (const path of ["frames/size", "frames"]) expect((await call("POST", path, { sourcePath, atMost: 1e6 }, false)).status).toBe(403);
    expect((await call("POST", "frames/size", { sourcePath: "Reprise" })).status).toBe(400);
    expect((await call("POST", "frames/size", { sourcePath, recoveryKey: "R1-A" })).status).toBe(400);
    for (const atMost of [undefined, 0, -1, 1.5, "9"]) expect((await call("POST", "frames", { sourcePath, atMost })).status).toBe(400);
    const { size } = (await call("POST", "frames/size", { sourcePath })).data;
    expect(size).toMatchObject({ count: 3, gone: 0, movies: { count: 1 }, bytes: 18_750 });
    expect(log().at(-1)!.mode).toBe(0o600);

    expect((await call("POST", "frames", { sourcePath, atMost: 10_000 })).data.import).toMatchObject({ what: "frames", running: true });
    expect(await done()).toMatchObject({ what: "frames", report: { sourcePath, pictures: 2, bytes: 10_000, atLimit: true } });
    expect(readdirSync(join(workspaceDir, "uploads"))).toHaveLength(2);

    // A stop ends the program, and what came stays.
    how("stuck");
    const next = async (go: () => Promise<unknown>) => { const before = log().length, going = go(); await vi.waitFor(() => expect(log().length).toBe(before + 1), 5000); return going; };
    const { id } = (await next(() => call("POST", "frames", { sourcePath, atMost: 10_000 })) as Awaited<ReturnType<typeof call>>).data.import;
    expect((await call("DELETE", `import/${id}`)).data.import).toMatchObject({ running: false, what: "frames", report: { stopped: true, pictures: 0 } });
    expect(readdirSync(join(workspaceDir, "uploads"))).toHaveLength(2);

    // Incognito ends a look, and lets none begin.
    let look!: ReturnType<typeof call>;
    await next(async () => { look = call("POST", "frames/size", { sourcePath }); });
    await enterIncognito({ ctx, body: {} });
    expect((await look).status).toBe(409);
    expect(log().filter(({ pid }) => isRunning(pid))).toEqual([]);
    for (const path of ["frames/size", "frames"]) expect((await call("POST", path, { sourcePath, atMost: 1e6 })).status).toBe(409);
    expect(readdirSync(workspaceDir)).not.toContain(".reprise-import");
  } finally {
    await ctx.repriseImport.close();
    await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
    ctx.db.close();
  }
});
