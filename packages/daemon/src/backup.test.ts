import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BACKUP_JOB_ID, listBackups } from "@solum/core";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { syncBackupJob } from "./backup.js";

let workspaceDir: string;
let ctx: SolumContext;
let server: ReturnType<typeof createSolumServer>;

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-backup-daemon-"));
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  await rm(workspaceDir, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, {
    method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() as any };
}

describe("backup API", () => {
  it("backs up, verifies, previews and restores through the API", async () => {
    const created = await call("POST", "/api/records", { type: "task", title: "Before backup", provenance: "user_direct" });
    expect(created.status).toBe(200);
    const backup = await call("POST", "/api/backup");
    expect(backup.status).toBe(200);
    const id = backup.data.backup.id as string;

    const status = await call("GET", "/api/backup");
    expect(status.data.backups.map((b: { id: string }) => b.id)).toContain(id);
    expect(status.data.settings).toMatchObject({ automatic: false, keep: 7 });

    expect((await call("POST", "/api/backup/verify", { id })).data.result.ok).toBe(true);

    await call("POST", "/api/records", { type: "task", title: "After backup", provenance: "user_direct" });
    const preview = await call("POST", "/api/backup/restore/preview", { id });
    expect(preview.data.preview.ok).toBe(true);
    expect((await call("POST", "/api/backup/restore", { id })).status).toBe(400);

    const restored = await call("POST", "/api/backup/restore", { id, confirm: true });
    expect(restored.status).toBe(200);
    const records = await call("GET", "/api/records");
    const titles = records.data.records.map((r: { title: string }) => r.title);
    expect(titles).toContain("Before backup");
    expect(titles).not.toContain("After backup");
    // The daemon keeps working after the database was replaced.
    expect((await call("POST", "/api/records", { type: "task", title: "After restore", provenance: "user_direct" })).status).toBe(200);
  });

  it("refuses a damaged backup", async () => {
    const backup = await call("POST", "/api/backup");
    const id = backup.data.backup.id as string;
    const file = path.join(workspaceDir, "backups", id, "workspace", "solum.db");
    const bytes = await readFile(file);
    await writeFile(file, bytes.subarray(0, 100));
    expect((await call("POST", "/api/backup/verify", { id })).data.result.ok).toBe(false);
    const restored = await call("POST", "/api/backup/restore", { id, confirm: true });
    expect(restored.status).toBe(400);
    expect(restored.data.error).toMatch(/damaged/);
  });

  it("runs scheduled backups through the scheduler and keeps the chosen number", async () => {
    const saved = await call("PATCH", "/api/backup/settings", { automatic: true, schedule: "* * * * *", keep: 2 });
    expect(saved.status).toBe(200);
    expect(saved.data.settings.automatic).toBe(true);
    const job = await ctx.scheduler.getJob(BACKUP_JOB_ID);
    expect(job).toMatchObject({ type: "backup", enabled: true, schedule: "* * * * *" });

    for (let minute = 1; minute <= 3; minute++) {
      const run = await ctx.scheduler.runDueBackup(ctx.memoryHub, new Date(Date.UTC(2027, 0, 1, 0, minute, 5)));
      expect(run?.status).toBe("ok");
      expect(run?.jobType).toBe("backup");
    }
    const { backups } = await listBackups(ctx.db);
    expect(backups.length).toBe(2);
    expect(backups.every((b) => b.kind === "scheduled")).toBe(true);

    // Running it by hand from the scheduler works too.
    const manual = await ctx.scheduler.runJobNow(BACKUP_JOB_ID, ctx.memoryHub);
    expect(manual.status).toBe("ok");

    await call("PATCH", "/api/backup/settings", { automatic: false });
    await syncBackupJob(ctx.db, ctx.scheduler);
    expect((await ctx.scheduler.getJob(BACKUP_JOB_ID))?.enabled).toBe(false);
    expect((await call("PATCH", "/api/backup/settings", { keep: "many" })).status).toBe(400);
  });
});
