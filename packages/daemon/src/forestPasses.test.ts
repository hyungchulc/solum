import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

const python = process.platform === "win32" ? "" : execFileSync("sh", ["-c", "command -v python3 || true"], { encoding: "utf8" }).trim();
let dir: string, bin: string, root: string, ctx: SolumContext, server: http.Server;

async function start() {
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0, finishRestore: true });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
}
async function end() {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
}
beforeEach(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "solum-pass-routes-"))); bin = join(dir, "bin"); root = join(dir, "made up");
  mkdirSync(bin);
  for (const [name, file] of [["forest", "forest.cjs"], ["claude", "model.cjs"]] as const) {
    writeFileSync(join(bin, name), `#!${process.execPath}\n` + readFileSync(join(import.meta.dirname, "../../core/fixtures", file), "utf8")); runnable(join(bin, name));
  }
  if (python) symlinkSync(python, join(bin, "python3"));
  vi.stubEnv("PATH", bin); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
  for (const folder of [".forest/setup", "03 mtm", "04 stm"]) mkdirSync(join(root, folder), { recursive: true });
  writeFileSync(join(root, "forest.toml"), ""); writeFileSync(join(root, "04 stm/kiln.md"), "Blue.\n");
  for (const [id, name, keeper] of [["solum", "Solum", "nobody"], ["fern", "Fern", "this"]]) writeFileSync(join(root, `.forest/setup/${id}.json`), JSON.stringify({ name, answers: { main: "yes", conversations: "none", keeper } }));
  await start();
});
afterEach(async () => { await end(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = { "X-Solum-Request": "1" }) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() as any };
}
const NIGHTLY = "/api/scheduler/nightly_maintenance", kiln = () => readFileSync(join(root, "04 stm/kiln.md"), "utf8");

it.skipIf(!python)("takes each yes for itself, runs a pass, and puts back at the start what was cut off", async () => {
  const answers = { root, name: "Solum", main: true, conversations: "none", keeper: "other" };
  await call("POST", "/api/forest/setup", { ...answers, digest: (await call("POST", "/api/forest/preview", answers)).data.preview.digest });
  expect((await call("GET", "/api/forest")).data).toMatchObject({ agent: { keeper: "other" }, keeper: { name: "Fern", self: false } });
  for (const route of ["keeper", "keeper/preview"]) expect((await call("POST", `/api/forest/${route}`, {}, {})).status).toBe(403);
  const { digest } = (await call("POST", "/api/forest/keeper/preview", {})).data.preview;
  expect(await call("POST", "/api/forest/keeper", { digest })).toMatchObject({ status: 400, data: { text: { key: "{name} keeps this forest. Taking that over needs a yes of its own." } } });
  expect((await call("POST", "/api/forest/keeper", { digest: "x", takeOver: "fern" })).status).toBe(409);
  expect((await call("POST", "/api/forest/keeper", { digest, takeOver: "fern" })).data).toMatchObject({ agent: { keeper: "this" }, keeper: { name: "Solum", self: true } });

  const { offer } = (await call("GET", "/api/forest/passes")).data, put = async (pass: object) => call("PUT", `${NIGHTLY}/pipeline`, { version: (await call("GET", `${NIGHTLY}/pipeline`)).data.pipeline.version, steps: [{ kind: "forest_filing", enabled: true, onFailure: "stop", pass }] });
  expect(await put({ modelId: "claude", yes: offer.yes.daily.claude })).toMatchObject({ status: 409, data: { text: { key: expect.stringMatching(/^Stale yes/) } } });
  expect((await put({ modelId: "claude", yes: offer.yes.filing.claude })).status).toBe(200);

  // What stands in the workspace while the pages are put in place, kept to look like a crash right there.
  const undo = join(dir, "workspace/forest/undo"), saved = join(dir, "saved"), { sqlite } = ctx.db, prepare = sqlite.prepare.bind(sqlite);
  sqlite.prepare = ((sql: string) => { if (sql.startsWith("UPDATE scheduler_run_steps SET state = ?") && existsSync(undo)) cpSync(undo, saved, { recursive: true }); return prepare(sql); }) as typeof sqlite.prepare;
  writeFileSync(join(bin, "act"), 'await write("04 stm/kiln.md", "Red.\\n"); end("Filed.");');
  const { data: { run } } = await call("POST", `${NIGHTLY}/run`);
  expect([run.status, kiln()]).toEqual(["ok", "Red.\n"]);
  const detail = async () => (await call("GET", `${NIGHTLY}/runs/${run.id}`)).data.detail.steps[0];
  expect(await detail()).toMatchObject({ state: "ok", pages: [{ path: "03 mtm/board.md" }, { path: "04 stm/kiln.md", change: "changed" }] });
  // No list and no agent has the pages.
  for (const route of ["/api/bootstrap", `${NIGHTLY}/runs`, `${NIGHTLY}/pipeline`]) expect(JSON.stringify((await call("GET", route)).data)).not.toContain("+Red.");
  expect((await call("GET", "/api/sent?usedFor=forest_pass")).data.entries).toMatchObject([{ name: "claude", status: "ok" }]);

  await end(); cpSync(saved, undo, { recursive: true }); await start();
  expect([kiln(), existsSync(undo), (await call("GET", "/api/forest")).data.unfinished]).toEqual(["Blue.\n", false, undefined]);
  expect(await detail()).toMatchObject({ state: "interrupted" });

  // The forest cannot be asked at the next start, and is again when the user leaves it.
  cpSync(saved, undo, { recursive: true }); writeFileSync(join(root, "04 stm/kiln.md"), "Red.\n"); rmSync(join(bin, "python3"));
  const said = vi.spyOn(console, "error").mockImplementation(() => {});
  await end(); await start();
  expect(said.mock.calls.flat().join()).toMatch("Solum could not take the lock"); said.mockRestore();
  expect([kiln(), (await call("GET", "/api/forest")).data.unfinished]).toEqual(["Red.\n", root]);
  symlinkSync(python, join(bin, "python3"));
  expect((await call("DELETE", "/api/forest")).data).not.toHaveProperty("unfinished");
  expect([kiln(), (await call("GET", "/api/forest/passes")).data.offer]).toEqual(["Blue.\n", { models: expect.any(Array), yes: {} }]);
}, 40_000);

it.skipIf(!python)("believes the answer Another agent and a record of yesterday from somebody else, and takes them over only by a second yes", async () => {
  // Nobody is written down as the keeper of this forest.
  rmSync(join(root, ".forest/setup/fern.json"));
  const answers = { root, name: "Solum", main: true, conversations: "none", keeper: "other" };
  const setUp = async (more: object) => {
    const all = { ...answers, ...more };
    return call("POST", "/api/forest/setup", { ...all, digest: (await call("POST", "/api/forest/preview", all)).data.preview.digest });
  };
  expect((await setUp({})).data).toMatchObject({ agent: { keeper: "other" }, keeper: { self: false, other: true } });
  expect((await call("GET", "/api/forest")).data).toMatchObject({ agent: { keeper: "other" }, keeper: { self: false, other: true } });
  const unnamed = (await call("POST", "/api/forest/keeper/preview", {})).data.preview;
  expect(unnamed.from).toEqual({ id: "~other" });
  expect(await call("POST", "/api/forest/keeper", { digest: unnamed.digest })).toMatchObject({ status: 400, data: { text: { key: "Another agent keeps this forest. Taking that over needs a yes of its own." } } });
  expect((await call("POST", "/api/forest/keeper", { digest: unnamed.digest, takeOver: "~other" })).data).toMatchObject({ agent: { keeper: "this" }, keeper: { name: "Solum", self: true } });

  // Back to "Nobody yet", and the forest has a record of yesterday that somebody other than Solum wrote.
  writeFileSync(join(root, "forest.toml"), 'timezone = "Asia/Seoul"\n');
  const yesterday = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul", dateStyle: "short" }).format(new Date(Date.now() - 86_400_000));
  mkdirSync(join(root, "05 daily"), { recursive: true });
  writeFileSync(join(root, "05 daily", `${yesterday}.md`), `<!-- block: fern ${yesterday}T09:15 -->\n\nKept the kiln.\n`);
  await setUp({ keeper: "nobody" });
  const preview = (await call("POST", "/api/forest/keeper/preview", {})).data.preview;
  expect(preview).toMatchObject({ from: { id: "~other" }, recent: { day: yesterday, by: "fern", when: "yesterday" } });
  expect(await call("POST", "/api/forest/keeper", { digest: preview.digest })).toMatchObject({ status: 400, data: { text: { key: "Another agent keeps this forest. Taking that over needs a yes of its own." } } });
  expect((await call("POST", "/api/forest/keeper", { digest: preview.digest, takeOver: "~other" })).data).toMatchObject({ agent: { keeper: "this" }, keeper: { name: "Solum", self: true } });
}, 40_000);
