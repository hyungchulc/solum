import { chmod, mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { createServer as createHttpServer } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "@solum/core";
import { diagnose, formatDoctorReport, doctorExitCode } from "./doctor.js";

let root: string;
let workspace: string;
let bin: string;
const run = (port = 0) => diagnose({ workspaceDir: workspace, port });
const check = (report: Awaited<ReturnType<typeof run>>, id: string) => report.checks.find((row) => row.id === id);
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "solum-doctor-secret-path-"));
  workspace = join(root, "workspace");
  bin = join(root, "bin");
  await mkdir(workspace, { mode: 0o700 });
  await mkdir(bin);
  vi.stubEnv("PATH", bin);
  vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
  const db = new OneDb({ workspaceDir: workspace });
  db.close();
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });

describe("doctor (offline workspace)", () => {
  it("reports a healthy workspace and missing optional CLIs without changing the database", async () => {
    const dbPath = join(workspace, "solum.db");
    const before = await readFile(dbPath);
    const result = await run();
    expect(check(result, "workspace")?.status).toBe("pass");
    expect(check(result, "database")?.status).toBe("pass");
    expect(check(result, "database.integrity")).toEqual({ id: "database.integrity", status: "pass", message: "Database passed a quick integrity check." });
    expect(check(result, "database.filesystem")).toEqual({ id: "database.filesystem", status: "pass", message: "Workspace is on a local filesystem." });
    expect(check(result, "cli.codex")?.status).toBe("warn");
    expect(doctorExitCode(result)).toBe(0);
    expect(await readFile(dbPath)).toEqual(before);
    expect(JSON.stringify(result)).not.toContain(root);
    expect(formatDoctorReport(result)).not.toContain(root);
  });
  it("reports a damaged database as database.integrity fail without modifying the file or exposing its path", async () => {
    const dbPath = join(workspace, "solum.db");
    const db = new OneDb({ workspaceDir: workspace });
    db.createRecord({ type: "note", title: "Big", body: "x".repeat(8000), provenance: "user_direct" });
    db.close();
    const bytes = await readFile(dbPath);
    bytes.fill(0xff, 4096, Math.min(bytes.length, 8192));
    await writeFile(dbPath, bytes);
    const result = await run();
    expect(check(result, "database.integrity")).toEqual({
      id: "database.integrity", status: "fail",
      message: "Database integrity check failed. Restore a verified backup or check the disk; the damaged file is kept.",
    });
    expect(doctorExitCode(result)).toBe(1);
    expect(await readFile(dbPath)).toEqual(bytes);
    expect(JSON.stringify(result)).not.toContain(root);
  });

  it("reports the kind of filesystem the workspace is on, without writing to the database or exposing its path", async () => {
    const dbPath = join(workspace, "solum.db");
    const before = await readFile(dbPath);
    const withFs = (kind: "local" | "synced" | "network" | "unknown", reason: string) =>
      diagnose({ workspaceDir: workspace, port: 0, filesystem: () => ({ kind, reason }) });
    expect(check(await withFs("synced", "Dropbox"), "database.filesystem")).toMatchObject({ status: "warn" });
    expect(check(await withFs("synced", "Dropbox"), "database.filesystem")?.message).toContain("Move the workspace to a local folder");
    const network = await withFs("network", "NFS mount");
    expect(check(network, "database.filesystem")?.status).toBe("fail");
    expect(check(network, "database.filesystem")?.message).toContain("SOLUM_ALLOW_NETWORK_WORKSPACE=1");
    expect(doctorExitCode(network)).toBe(1);
    expect(check(await withFs("unknown", "filesystem type could not be read"), "database.filesystem")?.status).toBe("warn");
    expect(check(await withFs("local", "local filesystem"), "database.filesystem")?.status).toBe("pass");
    expect(await readFile(dbPath)).toEqual(before);
    expect(JSON.stringify(network)).not.toContain(workspace);
  });

  it("does not repair shared file modes or create an absent database", async () => {
    if (process.platform === "win32") return;
    const dbPath = join(workspace, "solum.db");
    await chmod(dbPath, 0o644);
    const result = await run();
    expect(check(result, "database.permissions")?.status).toBe("fail");
    expect(doctorExitCode(result)).toBe(1);
    expect((await stat(dbPath)).mode & 0o777).toBe(0o644);
    await rm(dbPath);
    expect(check(await run(), "database")?.status).toBe("warn");
    await expect(stat(dbPath)).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("does not initialize an absent workspace or expose invalid persisted data", async () => {
    const absent = join(root, "absent");
    const noWorkspace = await diagnose({ workspaceDir: absent, port: 0 });
    expect(check(noWorkspace, "workspace")?.status).toBe("warn");
    expect(doctorExitCode(noWorkspace)).toBe(0);
    await expect(stat(absent)).rejects.toMatchObject({ code: "ENOENT" });
    const db = new OneDb({ workspaceDir: workspace });
    db.setSetting("scheduler.timeZone", "SECRET_INVALID_ZONE");
    db.close();
    const result = await run();
    expect(check(result, "database")?.status).toBe("pass");
    expect(check(result, "config.scheduler.timeZone")?.status).toBe("warn");
    expect(check(result, "scheduler")?.status).toBe("pass");
    expect(JSON.stringify(result)).not.toContain("SECRET_INVALID_ZONE");
    expect((await diagnose({ workspaceDir: workspace, port: 0, full: true })).workspace).toBe(workspace);
  });
  it("fails an existing non-directory and malformed registry without hiding other checks", async () => {
    const file = join(root, "not-a-workspace"); await writeFile(file, "synthetic");
    expect(check(await diagnose({workspaceDir:file,port:0}), "workspace")?.status).toBe("fail");
    const db = new OneDb({workspaceDir:workspace}); db.setSetting("memory.connectedDirs", "SECRET_BAD_REGISTRY"); db.close();
    const result = await run();
    expect(check(result,"config.memory.connectedDirs")?.status).toBe("fail");
    expect(check(result,"memory")?.status).toBe("warn");
    expect(check(result,"scheduler")?.status).toBe("pass");
    expect(JSON.stringify(result)).not.toContain("SECRET_BAD_REGISTRY");
  });
  it("reports unreachable folders and plugin manifest failures without loading plugin code or exposing paths", async () => {
    const connected = join(root, "unmounted-secret");
    const plugin = join(root, "secret-plugin");
    await mkdir(plugin);
    await writeFile(join(plugin, "solum-memory.json"), JSON.stringify({ id: "private-id", name: "Secret", main: "index.mjs" }));
    const marker = join(root, "executed");
    await writeFile(join(plugin, "index.mjs"), `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'executed'); throw Error('Secret');`);
    const db = new OneDb({ workspaceDir: workspace });
    db.setSetting("memory.connectedDirs", { "memory-forest": connected });
    db.setSetting("memory.plugins", { "private-id": plugin, "missing-id": join(root, "missing") });
    db.close();
    const result = await run();
    expect(check(result, "memory.memory-forest")?.status).toBe("fail");
    expect(check(result, "memory.plugin.1")?.status).toBe("warn");
    expect(check(result, "memory.plugin.2")?.status).toBe("fail");
    expect(JSON.stringify(result)).not.toMatch(/private-id|secret-plugin|unmounted-secret|missing-id/);
    await expect(stat(marker)).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("uses only the CLI auth status, discards output, and fails a configured missing CLI", async () => {
    if (process.platform === "win32") return;
    await writeFile(join(bin, "codex"), '#!/bin/sh\n[ "$1 $2" = "login status" ] || exit 7\necho SUPER_SECRET\nexit 0\n', { mode: 0o700 });
    const db = new OneDb({ workspaceDir: workspace });
    db.setSetting("models.defaultProvider", "claude");
    db.close();
    const result = await run();
    expect(check(result, "cli.codex")?.status).toBe("pass");
    expect(check(result, "cli.claude")?.status).toBe("fail");
    expect(JSON.stringify(result)).not.toContain("SUPER_SECRET");
  });
  it("checks only local inventory and rejects redirects and remote models", async () => {
    const db = new OneDb({ workspaceDir: workspace });
    db.setSetting("memory.embeddingModel", "synthetic-model");
    db.close();
    let mode: "local" | "remote" | "redirect" = "local";
    const paths: string[] = [];
    const server = createHttpServer((req, res) => {
      paths.push(req.url ?? "");
      if (mode === "redirect") { res.writeHead(302, { location: "/not-inventory" }); res.end(); return; }
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ models: [{ name: "synthetic-model:latest", ...(mode === "remote" ? { remote_host: "private-cloud" } : {}) }] }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      vi.stubEnv("OLLAMA_HOST", `127.0.0.1:${(server.address() as {port:number}).port}`);
      expect(check(await run(), "embedding")?.status).toBe("pass");
      mode = "remote";
      expect(check(await run(), "embedding")?.status).toBe("fail");
      mode = "redirect";
      expect(check(await run(), "embedding")?.status).toBe("fail");
      expect(paths).toEqual(["/api/tags", "/api/tags", "/api/tags"]);
    } finally { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); }
  });
  it("distinguishes occupied loopback ports and refuses remote embedding checks", async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const db = new OneDb({ workspaceDir: workspace });
      db.setSetting("memory.embeddingModel", "private-embedding-model");
      db.close();
      vi.stubEnv("OLLAMA_HOST", "https://example.invalid/private-secret");
      const result = await run((server.address() as {port:number}).port);
      expect(check(result, "port")?.status).toBe("warn");
      expect(check(result, "embedding")?.status).toBe("fail");
      expect(JSON.stringify(result)).not.toMatch(/example.invalid|private-secret|private-embedding-model/);
    } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
  });
});

describe("doctor on Windows access lists", () => {
  const USER_SID = "S-1-5-21-1111111111-2222222222-3333333333-1001";
  const aclOutput = (path: string, shared: boolean) => `${path} *S-1-5-18:(OI)(CI)(F)\n    *S-1-5-32-544:(OI)(CI)(F)\n    *${USER_SID}:(OI)(CI)(F)\n${shared ? "    *S-1-5-32-545:(I)(OI)(CI)(RX)\n" : ""}`;
  let shared: "none" | "workspace" | "database" | "unreadable" = "none";
  const run = (program: string, args: string[]) => {
    if (shared === "unreadable" || !program.endsWith("icacls.exe") || args[1] !== "/sid") return { status: 1, stdout: "", stderr: "denied" };
    const path = args[0]!;
    return { status: 0, stdout: aclOutput(path, shared === "workspace" ? path === workspace : shared === "database" && path.startsWith(join(workspace, "solum.db"))), stderr: "" };
  };
  const diagnoseWindows = () => diagnose({ workspaceDir: workspace, port: 0, acl: { platform: "win32", run, userSid: USER_SID, systemRoot: "C:\\Windows" } });

  it("reports the workspace and database access lists instead of POSIX file modes", async () => {
    shared = "none";
    const healthy = await diagnoseWindows();
    expect(check(healthy, "workspace.permissions")).toMatchObject({ status: "pass", message: "Workspace directory has private file modes." });
    expect(check(healthy, "database.permissions")).toMatchObject({ status: "pass", message: "Database and existing SQLite sidecars have private file modes." });
    expect(JSON.stringify(healthy)).not.toContain("POSIX file modes");

    shared = "workspace";
    const workspaceShared = await diagnoseWindows();
    expect(check(workspaceShared, "workspace.permissions")?.status).toBe("warn");
    expect(check(workspaceShared, "database.permissions")?.status).toBe("pass");

    shared = "database";
    const databaseShared = await diagnoseWindows();
    expect(check(databaseShared, "workspace.permissions")?.status).toBe("pass");
    expect(check(databaseShared, "database.permissions")?.status).toBe("fail");
    expect(doctorExitCode(databaseShared)).toBe(1);
  });

  it("fails closed when the access lists cannot be read", async () => {
    shared = "unreadable";
    const result = await diagnoseWindows();
    expect(check(result, "workspace.permissions")?.status).toBe("fail");
    expect(check(result, "database.permissions")?.status).toBe("fail");
  });
});
