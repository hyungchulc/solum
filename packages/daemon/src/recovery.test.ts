import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { beginRun } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let workspaceDir: string;
let ctx: SolumContext;
let server: http.Server;

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-recovery-daemon-"));
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  // A memory plugin has no way to close what it keeps open, and Windows deletes no such file before the tests have ended.
  await rm(workspaceDir, { recursive: true, force: true }).catch((error) => { if (process.platform !== "win32") throw error; });
});

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = { "X-Solum-Request": "1" }) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, {
    method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : undefined };
}

describe("crash recovery endpoints", () => {
  it("reports safe mode and the crash log, lets the user turn safe mode on and off, and leaves jobs alone while it is on", async () => {
    const initial = await call("GET", "/api/recovery");
    expect(initial.status).toBe(200);
    expect(initial.data.recovery).toEqual({ safeMode: { on: false }, running: false, uncleanShutdown: false, crashes: [], errors: [], restartRequired: false });

    const on = await call("PUT", "/api/recovery/safe-mode", { on: true });
    expect(on.status).toBe(200);
    expect(on.data.recovery.safeMode).toEqual({ on: true, source: "file", requestedAt: expect.any(String) });
    expect(existsSync(path.join(workspaceDir, "recovery", "safe-mode.json"))).toBe(true);

    // While safe mode is on, no scheduled job has a next time; the setting itself is unchanged.
    const bootstrap = await call("GET", "/api/bootstrap");
    expect(bootstrap.status).toBe(200);
    expect(bootstrap.data.nextRuns).toEqual({});
    expect(bootstrap.data.settings.scheduler.enabled).toBe(true);

    const { audit } = (await call("GET", "/api/security")).data;
    expect(audit.find((entry: { target: string }) => entry.target === "safe mode on")).toMatchObject({
      allowed: true, action: "settings_change", target: "safe mode on", actor: "desktop_ui",
    });

    const off = await call("PUT", "/api/recovery/safe-mode", { on: false });
    expect(off.status).toBe(200);
    expect(off.data.recovery.safeMode).toEqual({ on: false });
    expect(existsSync(path.join(workspaceDir, "recovery", "safe-mode.json"))).toBe(false);
    expect((await call("GET", "/api/bootstrap")).data.nextRuns).not.toEqual({});

    for (const body of [{}, { on: "yes" }, { on: 1 }]) {
      expect((await call("PUT", "/api/recovery/safe-mode", body)).status).toBe(400);
    }
    expect((await call("GET", "/api/recovery")).data.recovery.safeMode).toEqual({ on: false });
  });

  it("shows a run that left its marker as an unclean stop, and empties the local crash log on request", async () => {
    const gone = spawnSync(process.execPath, ["-e", "process.exit(0)"]).pid!;
    beginRun(workspaceDir, { pid: gone, now: new Date("2026-01-01T00:00:00Z"), safeMode: false });
    const shown = (await call("GET", "/api/recovery")).data.recovery;
    expect(shown).toMatchObject({ running: false, uncleanShutdown: true });
    expect(shown.crashes).toEqual([]);

    // The next run records the stop; the status says so for the whole run, without any text the user wrote.
    beginRun(workspaceDir, { pid: process.pid, now: new Date("2026-01-02T00:00:00Z"), safeMode: false });
    const during = (await call("GET", "/api/recovery")).data.recovery;
    expect(during).toMatchObject({ running: true, uncleanShutdown: true });
    expect(during.crashes).toEqual([{ at: "2026-01-02T00:00:00.000Z", kind: "unclean_stop", pid: gone, startedAt: "2026-01-01T00:00:00.000Z", safeMode: false }]);
    expect(JSON.stringify(during)).not.toContain(workspaceDir);

    const cleared = await call("DELETE", "/api/recovery/crashes");
    expect(cleared.status).toBe(200);
    expect(cleared.data.recovery.crashes).toEqual([]);
  });

  it("gates a loaded plugin the moment safe mode is on and says a restart is still required", async () => {
    const example = path.resolve(import.meta.dirname, "../../../examples/memory-plugin");
    const added = await call("POST", "/api/memory/plugins", { dirPath: example });
    expect(added.status).toBe(200);
    const kind = added.data.kind as string;
    expect((await call("POST", "/api/memory/switch", { kind })).status).toBe(200);
    expect((await call("GET", "/api/recovery")).data.recovery.restartRequired).toBe(false);

    const on = await call("PUT", "/api/recovery/safe-mode", { on: true });
    expect(on.status).toBe(200);
    expect(on.data.recovery.restartRequired).toBe(true);
    // The plugin stays selected, but the hub answers through its stand-in and calls none of the plugin's code.
    expect(ctx.memoryHub.activeKind).toBe(kind);
    expect(await ctx.memoryHub.status()).toMatchObject({ kind, unavailableDir: example, fileCount: 0 });
    const bootstrap = await call("GET", "/api/bootstrap");
    expect(bootstrap.status).toBe(200);
    expect(bootstrap.data.activeMemorySystem).toBe(kind);
    expect(bootstrap.data.memoryStatuses.find((status: { kind: string }) => status.kind === kind)).toMatchObject({ unavailableDir: example });

    const off = await call("PUT", "/api/recovery/safe-mode", { on: false });
    expect(off.data.recovery.restartRequired).toBe(false);
    expect(ctx.memoryHub.kinds).toContain(kind);
    expect((await ctx.memoryHub.status()).unavailableDir).toBeUndefined();
  });

  it("uses the notes folder of the user with the plugin that comes with Solum, and names that folder and never its own", async () => {
    const notes = path.join(workspaceDir, "My notes"), source = `solum:memory-plugin-markdown#${notes}`;
    const { data: { included } } = await call("GET", "/api/memory/plugins");
    expect(included).toEqual([{ source: "solum:memory-plugin-markdown", id: "markdown-folder", name: "Markdown folder" }]);
    // A folder that is not there is a typing mistake, and nothing is made.
    expect((await call("POST", "/api/memory/plugins/look", { dirPath: source })).status).toBe(400);
    expect(await call("POST", "/api/memory/plugins", { dirPath: "solum:memory-plugin-markdown" })).toMatchObject({ status: 400, data: { text: { key: "Choose the folder with your notes first. It must be an absolute path." } } });
    await mkdir(notes, { recursive: true });
    await writeFile(path.join(notes, "trip.md"), "# Trip\n\nTo Jeju.\n");
    const { plugin } = (await call("POST", "/api/memory/plugins/look", { dirPath: source })).data;
    expect(await call("POST", "/api/memory/plugins", { dirPath: source, digest: "other" })).toMatchObject({ status: 409 });
    expect(await call("POST", "/api/memory/plugins", { dirPath: source, digest: plugin.digest })).toMatchObject({ status: 200, data: { kind: "custom:markdown-folder", status: { fileCount: 1 } } });
    expect((await call("POST", "/api/memory/switch", { kind: "custom:markdown-folder" })).status).toBe(200);
    expect((await ctx.memoryHub.getAdapter("custom:markdown-folder").read("trip.md")).content).toContain("To Jeju.");
    const { permissions } = (await call("GET", "/api/permissions")).data;
    expect(permissions.find((one: { kind: string }) => one.kind === "plugin")).toMatchObject({ name: "markdown-folder", place: notes });
    expect((await call("POST", "/api/memory/plugins", { dirPath: source, reload: "custom:markdown-folder" })).status).toBe(200);
    await call("PUT", "/api/recovery/safe-mode", { on: true });
    expect((await ctx.memoryHub.status()).fileCount).toBe(0);
    await call("PUT", "/api/recovery/safe-mode", { on: false });
  });

  it("asks for a restart even when a plugin's code began running and loading it then failed", async () => {
    const folder = path.join(workspaceDir, "half-loaded-plugin");
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, "solum-memory.json"), JSON.stringify({ id: "half", name: "Half", main: "index.mjs" }));
    await writeFile(path.join(folder, "index.mjs"), "export default () => { throw new Error('load failed after the code began'); };\n");
    const added = await call("POST", "/api/memory/plugins", { dirPath: folder });
    expect(added).toMatchObject({ status: 400, data: { error: expect.stringContaining("load failed after the code began") } });
    expect(ctx.memoryHub.kinds).not.toContain("custom:half");
    // Its code already ran in this process: while safe mode is on, a restart is still what stops it for good.
    const on = await call("PUT", "/api/recovery/safe-mode", { on: true });
    expect(on.status).toBe(200);
    expect(on.data.recovery.restartRequired).toBe(true);
    await call("PUT", "/api/recovery/safe-mode", { on: false });
  });

  it("keeps saying a restart is required after the plugin that ran in this process was removed", async () => {
    const example = path.resolve(import.meta.dirname, "../../../examples/memory-plugin");
    const added = await call("POST", "/api/memory/plugins", { dirPath: example });
    expect(added.status).toBe(200);
    const kind = added.data.kind as string;
    expect((await call("POST", "/api/memory/switch", { kind: "memory-forest", replace: ctx.memoryHub.instance() })).status).toBe(200);
    await call("PUT", "/api/recovery/safe-mode", { on: true });
    expect((await call("GET", "/api/recovery")).data.recovery.restartRequired).toBe(true);
    const removed = await call("DELETE", `/api/memory/plugins/${encodeURIComponent(kind.slice("custom:".length))}`);
    expect(removed.status).toBe(200);
    // Its timers may still be running in this process: the history stays until a restart.
    expect(ctx.memoryHub.kinds).not.toContain(kind);
    expect((await call("GET", "/api/recovery")).data.recovery.restartRequired).toBe(true);
    await call("PUT", "/api/recovery/safe-mode", { on: false });
  });

  it("takes the kind and the place of an error of the app's window, and nothing else", async () => {
    for (const body of [{ kind: "TypeError", place: "HomeView" }, { kind: "TypeError", place: "HomeView" }, { kind: "RangeError", place: "index-Bx3_q.js:12:3456" }]) {
      expect(await call("POST", "/api/recovery/errors", body)).toEqual({ status: 200, data: { noted: true } });
    }
    const entry = { at: expect.any(String), version: expect.stringMatching(/^\d+\.\d+\.\d+$/), from: "app" };
    const { errors } = (await call("GET", "/api/recovery")).data.recovery;
    expect(errors).toEqual([{ ...entry, kind: "TypeError", place: "HomeView", count: 2 }, { ...entry, kind: "RangeError", place: "index-Bx3_q.js:12:3456", count: 1 }]);

    for (const body of [
      {}, { kind: "TypeError" }, { place: "HomeView" }, { kind: "TypeError", place: "HomeView", message: "Ada Example" }, { kind: 1, place: "HomeView" },
      { kind: "cannot read the note of Ada", place: "HomeView" }, { kind: "TypeError", place: "/Users/ada/notes.md:1:2" }, { kind: "TypeError", place: "Home View" },
      { kind: "TypeError", place: "..:1:2" }, { kind: "TypeError", place: "tauri://localhost/a.js:1:2" }, { kind: "T".repeat(61), place: "HomeView" }, { kind: "TypeError", place: "a".repeat(81) },
      { kind: "TypeError\nAda", place: "HomeView" }, { kind: "TypeError", place: "HomeView\n" },
    ]) expect((await call("POST", "/api/recovery/errors", body)).status, JSON.stringify(body)).toBe(400);
    expect((await call("GET", "/api/recovery")).data.recovery.errors).toEqual(errors);

    // The window can fail before it knows a workspace, so it names none (#727). Nobody else gets in: no other site, and nothing that does not say that it is the app.
    expect((await call("POST", "/api/recovery/errors", { kind: "TypeError", place: "HomeView" }, {})).status).toBe(403);
    expect((await call("POST", "/api/recovery/errors", { kind: "TypeError", place: "HomeView" }, { "X-Solum-Request": "1", Origin: "https://example.com" })).status).toBe(403);
    expect((await call("GET", "/api/recovery")).data.recovery.errors).toEqual(errors);

    // Incognito writes nothing, and the answer says so.
    expect((await call("PUT", "/api/incognito", { on: true, reads: true })).status).toBe(200);
    expect(await call("POST", "/api/recovery/errors", { kind: "TypeError", place: "Incognito" })).toEqual({ status: 200, data: { noted: false } });
    expect((await call("DELETE", "/api/recovery/crashes")).data.recovery).toMatchObject({ crashes: [], errors: [] });
  });
});
