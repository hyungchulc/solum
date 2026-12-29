import { mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { ALLOW_NETWORK_WORKSPACE_ENV, checkWorkspaceFilesystem } from "./workspaceFilesystemStatus.js";

const roots: string[] = [];
const makeWorkspace = async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "solum-fs-status-"));
  roots.push(root);
  return root;
};
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe("workspace filesystem status", () => {
  it("warns for a synced workspace and names the folder and what to do", async () => {
    const workspaceDir = await makeWorkspace();
    const warn = vi.fn();
    const state = checkWorkspaceFilesystem(workspaceDir, { classify: () => ({ kind: "synced", reason: "Dropbox" }), env: {}, warn });
    expect(state).toMatchObject({ kind: "synced", reason: "Dropbox" });
    expect(state.warning).toContain(workspaceDir);
    expect(state.warning).toContain("Move the workspace to a local folder");
    expect(state.warning).toContain("backups already work with an external folder");
    expect(warn).toHaveBeenCalledWith(state.warning);
  });

  it("refuses a network workspace unless the override is set, and warns loudly when it is", async () => {
    const workspaceDir = await makeWorkspace();
    const classify = () => ({ kind: "network" as const, reason: "SMB/CIFS mount" });
    expect(() => checkWorkspaceFilesystem(workspaceDir, { classify, env: {}, warn: vi.fn() })).toThrow(/will not open the workspace/);
    expect(() => checkWorkspaceFilesystem(workspaceDir, { classify, env: {}, warn: vi.fn() })).toThrow(/Move the workspace to a local disk/);
    expect(() => checkWorkspaceFilesystem(workspaceDir, { classify, env: {}, warn: vi.fn() })).toThrow(new RegExp(`${ALLOW_NETWORK_WORKSPACE_ENV}=1`));
    const warn = vi.fn();
    const state = checkWorkspaceFilesystem(workspaceDir, { classify, env: { [ALLOW_NETWORK_WORKSPACE_ENV]: "1" }, warn });
    expect(state).toMatchObject({ kind: "network", reason: "SMB/CIFS mount", override: true });
    expect(state.warning).toContain("network filesystem");
    expect(warn).toHaveBeenCalledWith(state.warning);
  });

  it("warns at start for a synced workspace and carries the state in /api/bootstrap", async () => {
    const workspaceDir = await makeWorkspace();
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    let ctx: SolumContext | undefined;
    let server: http.Server | undefined;
    try {
      ctx = await createSolumContext({ workspaceDir, port: 0, filesystem: () => ({ kind: "synced", reason: "Dropbox" }) });
      expect(ctx.workspaceFilesystem).toMatchObject({ kind: "synced", reason: "Dropbox" });
      expect(ctx.workspaceFilesystem.warning).toContain("Move the workspace to a local folder");
      expect(warning.mock.calls.some(([message]) => String(message).includes(workspaceDir))).toBe(true);
      server = createSolumServer(ctx);
      await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
      const response = await fetch(`http://127.0.0.1:${ctx.port}/api/bootstrap`);
      expect(response.status).toBe(200);
      const data = await response.json() as { workspaceFilesystem: { kind: string; reason: string; warning?: string } };
      expect(data.workspaceFilesystem).toMatchObject({ kind: "synced", reason: "Dropbox" });
      expect(data.workspaceFilesystem.warning).toContain("Move the workspace to a local folder");
    } finally {
      server?.closeAllConnections();
      await new Promise<void>((resolve) => server ? server.close(() => resolve()) : resolve());
      ctx?.db.close();
    }
  });

  it("refuses to open a workspace on a network filesystem before creating a database", async () => {
    const workspaceDir = await makeWorkspace();
    await expect(createSolumContext({ workspaceDir, port: 0, filesystem: () => ({ kind: "network", reason: "NFS mount" }) }))
      .rejects.toThrow(/NFS mount.*Move the workspace to a local disk/s);
    expect(await readdir(workspaceDir)).not.toContain("solum.db");
  });

  it("starts on a network filesystem when the user set the override, and reports it", async () => {
    vi.stubEnv(ALLOW_NETWORK_WORKSPACE_ENV, "1");
    const workspaceDir = await makeWorkspace();
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    let ctx: SolumContext | undefined;
    try {
      ctx = await createSolumContext({ workspaceDir, port: 0, filesystem: () => ({ kind: "network", reason: "NFS mount" }) });
      expect(ctx.workspaceFilesystem).toMatchObject({ kind: "network", reason: "NFS mount", override: true });
      expect(warning.mock.calls.some(([message]) => String(message).includes("network filesystem"))).toBe(true);
    } finally {
      ctx?.db.close();
    }
  });

  it("warns for a workspace whose filesystem type could not be determined instead of calling it local", async () => {
    const workspaceDir = await makeWorkspace();
    const warn = vi.fn();
    const state = checkWorkspaceFilesystem(workspaceDir, { classify: () => ({ kind: "unknown", reason: "unrecognized filesystem type 0x12345678" }), env: {}, warn });
    expect(state).toMatchObject({ kind: "unknown" });
    expect(state.warning).toContain("could not determine the filesystem type");
    expect(state.warning).toContain(workspaceDir);
    expect(warn).toHaveBeenCalledWith(state.warning);
  });

  it("refuses a workspace whose database or sidecar file is a symbolic link", async () => {
    const workspaceDir = await makeWorkspace();
    const classify = () => ({ kind: "local" as const, reason: "local filesystem" });
    expect(() => checkWorkspaceFilesystem(workspaceDir, { classify, databaseLinks: () => ["solum.db-wal"], env: {}, warn: vi.fn() }))
      .toThrow(/solum\.db-wal is a symbolic link/);
    await symlink(path.join(workspaceDir, "elsewhere.db"), path.join(workspaceDir, "solum.db"));
    await expect(createSolumContext({ workspaceDir, port: 0, filesystem: classify })).rejects.toThrow(/solum\.db is a symbolic link/);
    // Nothing was opened or created beside the link.
    expect(await readdir(workspaceDir)).toEqual(["solum.db"]);
  });

  it("runs the real classifier on an ordinary local workspace", async () => {
    const workspaceDir = await makeWorkspace();
    let ctx: SolumContext | undefined;
    try {
      ctx = await createSolumContext({ workspaceDir, port: 0 });
      // The structured macOS classifier now exposes the measured filesystem type;
      // Linux may have no name for its recognized magic. Still require local, with
      // neither warning nor network override.
      expect(ctx.workspaceFilesystem).toEqual({ kind: "local", reason: expect.stringMatching(/^local filesystem(?: \([a-z0-9_+-]+\))?$/i) });
    } finally {
      ctx?.db.close();
    }
  });
});
