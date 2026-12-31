import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { Place } from "@solum/core";
import { runnable } from "../../../scripts/testing/stand-in.mjs";
import { surroundings } from "../../../scripts/testing/stoppable.mjs";

/** A real solumd on a computer of its own: with its own home, its own temporary folder and no programs but a stand-in for a model. */
let dir: string, home: string, temporary: string, port: number, solumd: ChildProcess;
/** What was on it before Solum started. */
let there: string[];

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port: free } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return free;
}

beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), "solum-removal-")));
  [home, temporary] = [path.join(dir, "home"), path.join(dir, "tmp")];
  for (const folder of [home, temporary, path.join(dir, "bin"), path.join(dir, "backups"), path.join(dir, "out")]) await mkdir(folder);
  const model = path.join(dir, "bin", "claude");
  await writeFile(model, `#!${process.execPath}\nprocess.stdin.resume().on("end", () => console.log(JSON.stringify({ type: "result", result: "An answer" })));\n`);
  runnable(model);
  // Another program has a configuration here.
  await writeFile(path.join(home, ".claude.json"), "{\"mine\":true}");
  there = await files(dir);
  port = await freePort();
  solumd = spawn(process.execPath, ["--import", pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href, path.join(import.meta.dirname, "server.ts")], {
    cwd: home, stdio: ["ignore", "pipe", "pipe"], env: { ...surroundings, PATH: path.join(dir, "bin"), HOME: home, USERPROFILE: home, TMPDIR: temporary, TEMP: temporary, SOLUM_PORT: String(port), OLLAMA_HOST: "127.0.0.1:1", TSX_DISABLE_CACHE: "1" },
  });
  let log = "";
  for (const stream of [solumd.stdout!, solumd.stderr!]) stream.on("data", (part) => { log += part; });
  for (let tries = 0; !log.includes("listening"); tries++) {
    if (tries > 400 || solumd.exitCode !== null) throw new Error("solumd did not start: " + log);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}, 20_000);

afterEach(async () => {
  if (solumd.exitCode === null) { solumd.kill(); await once(solumd, "exit"); }
  await rm(dir, { recursive: true, force: true, maxRetries: 10 });
});

async function call(method: string, what: string, body?: object) {
  const response = await fetch(`http://127.0.0.1:${port}/api/${what}`, { method, headers: { "Content-Type": "application/json" }, ...(body && { body: JSON.stringify(body) }) });
  const data = await response.json();
  return { status: response.status, data };
}
const files = async (root: string): Promise<string[]> => (await Promise.all((await readdir(root, { withFileTypes: true })).map((entry) => (entry.isDirectory() ? files(path.join(root, entry.name)) : [path.join(root, entry.name)])))).flat();

it("lists every file that a running Solum has made, and none of another program", async () => {
  const workspace = path.join(home, ".solum"), wiki = path.join(dir, "wiki");
  await mkdir(wiki);
  await writeFile(path.join(wiki, "index.md"), "# Mine");
  there.push(path.join(wiki, "index.md"));
  const done = async (method: string, what: string, body?: object) => { const { status, data } = await call(method, what, body); expect([what, status, data.error]).toEqual([what, 200, undefined]); return data; };
  // One of everything that writes a file.
  const { attachment } = await done("POST", "upload", { name: "a.txt", contentBase64: Buffer.from("a").toString("base64") });
  expect((await done("POST", "chat", { message: "Hello", modelId: "claude", attachmentIds: [attachment.id] })).reply).toBe("An answer");
  await done("POST", "reprise/migrate", { sampleJsonl: JSON.stringify({ app_name: "Notes", captured_at: "2030-01-01T00:00:00Z", ocr_text: "Hello" }) });
  const { lease } = await done("POST", "recording", { title: "Weekly" });
  await done("POST", "recording/audio", { lease, offset: 0, contentBase64: Buffer.alloc(3200).toString("base64") });
  await done("PATCH", "settings", { advanced: { backupDir: path.join(dir, "backups") } });
  const { backup } = await done("POST", "backups");
  const seen = await done("GET", "backups");
  await done("POST", "backups/restore", { workspace: seen.workspace, folder: seen.folder, name: backup.name, digest: seen.backups[0].digest, confirm: true });
  await done("POST", "scheduler/nightly_maintenance/run");
  await done("POST", "memory/connect", { kind: "llm-wiki", dirPath: wiki });

  const { places, digest, mcp } = await done("GET", "removal") as { places: Place[]; digest: string; mcp: string };
  expect(mcp).toBe(`http://127.0.0.1:${port}/mcp`);
  const steps = (await done("POST", "removal/plan", { workspace, digest, ids: places.filter(({ owner, items }) => owner === "solum" && items.length).map(({ id }) => id) })).steps as { folders: { from: string; names: string[] }[] }[];
  const covered = steps.flatMap(({ folders }) => folders.flatMap(({ from, names }) => names.map((name) => path.join(from, name)))), before = new Set(there), now = await files(dir);
  const news = now.filter((file) => !before.has(file)), isCovered = (file: string) => covered.some((place) => file === place || file.startsWith(place + path.sep));
  expect(news.length).toBeGreaterThan(20);
  // The wiki is the user's. What Solum adds to it are the pages of a wiki, and they stay with it.
  const left = news.filter((file) => !isCovered(file));
  expect(left.filter((file) => !file.startsWith(wiki + path.sep))).toEqual([]);
  expect(left.filter((file) => !file.endsWith(".md"))).toEqual([]);
  expect(there.filter(isCovered)).toEqual([]);
  expect(await readFile(path.join(home, ".claude.json"), "utf8")).toBe("{\"mine\":true}");
  // Everything in the workspace has a kind, so it goes as one.
  expect(places.find(({ kind }) => kind === "workspace")).toMatchObject({ path: workspace, items: [{ path: workspace, folder: true }] });
  expect(places.find(({ kind }) => kind === "workspace")!.stays).toBeUndefined();
  expect(places.map(({ kind }) => kind).sort()).toEqual(["backups", "memory", "memory_notes", "program", "workspace"]);
  // It was only a plan.
  expect(await files(dir)).toEqual(expect.arrayContaining(now.filter((file) => !/-(?:wal|shm|journal)$/.test(file))));
}, 30_000);

it("makes a plan only for what was seen, in this workspace, and has nothing that removes", async () => {
  const workspace = path.join(home, ".solum"), { data: { places, digest } } = await call("GET", "removal"), ids = [places[0].id];
  expect((await call("POST", "removal/plan", { workspace: "/elsewhere", digest, ids })).status).toBe(409);
  expect((await call("POST", "removal/plan", { workspace, digest })).status).toBe(400);
  expect((await call("POST", "removal/plan", { workspace, digest, ids: ["workspace /"] })).status).toBe(400);
  await writeFile(path.join(workspace, "thesis.docx"), "mine");
  expect(await call("POST", "removal/plan", { workspace, digest, ids })).toMatchObject({ status: 409, data: { text: { key: expect.stringContaining("Stale list") } } });
  const next = (await call("GET", "removal")).data;
  const { data: { steps } } = await call("POST", "removal/plan", { workspace, digest: next.digest, ids });
  expect(steps).toMatchObject([{ stays: ["thesis.docx"] }]);
  expect(steps[0]).not.toHaveProperty("commands");
  expect(steps[0].folders).toMatchObject([{ from: workspace, names: expect.arrayContaining(["solum.db"]) }]);
  expect((await call("DELETE", "removal")).status).toBe(405);
});
