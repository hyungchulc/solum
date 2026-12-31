import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { askModel, OneDb, usePrograms, type ProgramView } from "@solum/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { diagnose, formatDoctorReport, sharedReport } from "./doctor.js";
import { ending, removeProgram, runnable } from "../../../scripts/testing/stand-in.mjs";

let root: string, ctx: SolumContext, server: http.Server;
const folder = (name: string) => join(root, name), codex = (name: string) => join(root, name, "codex" + ending);
const put = (name: string, command: string, version: string) => {
  mkdirSync(folder(name), { recursive: true });
  runnable(join(folder(name), command), `#!${process.execPath}
if (process.argv[2] === "--version") { console.log(${JSON.stringify(version)}); process.exit(0); }
if (process.argv[2] === "login") process.exit(0);
require("node:fs").readFileSync(0);
for (const line of [{ type: "item.completed", item: { type: "agent_message", text: ${JSON.stringify(name)} } }, { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } }]) console.log(JSON.stringify(line));`);
};
async function start() {
  ctx = await createSolumContext({ workspaceDir: folder("workspace"), port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
}
async function stop() {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close(); usePrograms(undefined);
}
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "solum-program-routes-"));
  put("one", "codex", "codex-cli 0.150.0"); put("two", "codex", "codex-cli 0.163.0");
  vi.stubEnv("PATH", [folder("one"), folder("two")].join(delimiter)); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
  await start();
});
afterEach(async () => { await stop(); vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true, maxRetries: 10 }); });

async function call(method = "GET", path = "/api/programs", body?: unknown, headers: Record<string, string> = { "X-Solum-Request": "1" }) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${path}`, { method, headers: { "Content-Type": "application/json", "X-Solum-Workspace": ctx.workspaceKey, ...headers }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: response.status, data: await response.json() as { programs: ProgramView[]; error?: string } };
}
const of = (programs: ProgramView[], command = "codex") => programs.find((program) => program.command === command)!;
const answer = async () => (await askModel("codex", { system: "S", prompt: "P" })).text;

it("shows both programs with their versions, uses the chosen one, and still does after a restart", async () => {
  expect(of((await call()).data.programs).found.map(({ path, version, used }) => [path, version, used])).toEqual([[codex("one"), "0.150.0", true], [codex("two"), "0.163.0", false]]);
  expect(await answer()).toBe("one");
  const { status, data } = await call("PUT", "/api/programs/codex", { path: codex("two") });
  expect([status, of(data.programs).chosen, await answer()]).toEqual([200, codex("two"), "two"]);
  await stop(); await start();
  expect([of((await call()).data.programs).found.map(({ used }) => used), await answer()]).toEqual([[false, true], "two"]);
  // Back to the first one that is found.
  expect(of((await call("PUT", "/api/programs/codex", { path: null })).data.programs)).not.toHaveProperty("chosen");
  expect(await answer()).toBe("one");
});

it("says that a chosen program is gone, also in the setup check and in a terminal, and takes no other one", async () => {
  await call("PUT", "/api/programs/codex", { path: codex("two") });
  removeProgram(codex("two"));
  expect(of((await call()).data.programs)).toMatchObject({ gone: codex("two"), found: [{ path: codex("one"), used: false }] });
  await expect(answer()).rejects.toThrow("Solum takes no other one by itself");
  const gone = { id: "cli.codex", status: "warn", message: "The program that you chose for this is gone. Choose one in Settings → Models. Solum takes no other one by itself." };
  const { report } = (await call("GET", "/api/doctor")).data as unknown as { report: Awaited<ReturnType<typeof diagnose>> };
  expect(report.checks).toContainEqual(gone);
  // `solum doctor` is a process of its own, which knows the choice only from the workspace.
  usePrograms(undefined);
  const own = await diagnose({ workspaceDir: folder("workspace"), port: 0 });
  expect(own.checks).toContainEqual(gone);
  expect(formatDoctorReport(own)).toContain("     cli.codex: the chosen program is gone from another folder\n     cli.codex: another one, Codex 0.150.0, in another folder");
  expect(sharedReport(own).programs).toMatchObject([{ command: "codex", chosen: "another folder", gone: "another folder", found: [{ path: "another folder", shown: "another folder", version: "0.150.0" }] }]);
  expect(JSON.stringify(sharedReport(own))).not.toContain(root);
  expect(formatDoctorReport({ ...own, workspace: "/w" })).toContain(JSON.stringify(codex("two")));
});

it("takes only a program that is there and is not another one, and only from the app", async () => {
  put("other", "codex", "codex-cli 9.0.0"); put("two", "agy", "2.1.400 (Claude Code)"); put("one", "cursor-agent", "grok 2.0.7 (11c359439e88)");
  expect((await call("GET", "/api/programs", undefined, {})).status).toBe(403);
  expect((await call("PUT", "/api/programs/codex", { path: codex("two") }, {})).status).toBe(403);
  for (const [command, path, status] of [["codex", codex("other"), 409], ["codex", "/bin/sh", 409], ["codex", 3, 400], ["codex", undefined, 400], ["agy", join(folder("two"), "agy" + ending), 409], ["cursor-agent", join(folder("one"), "cursor-agent" + ending), 400], ["sh", "/bin/sh", 404]] as const) {
    expect((await call("PUT", `/api/programs/${command}`, { path })).status, `${command} ${path}`).toBe(status);
  }
  const db = new OneDb({ workspaceDir: folder("workspace") });
  try { expect(db.getSetting("models.programs")).toBeNull(); } finally { db.close(); }
  expect(of((await call()).data.programs, "cursor-agent")).toMatchObject({ meant: "cursor", choice: false, found: [{ is: "grok", version: "2.0.7" }] });
});
