import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { Recordings } from "../meetings/recordings.js";
import { PermissionStore } from "../security/permissions.js";
import { getSettings, updateSettings } from "../settings/settings.js";
import { createBackup, PLUGIN_DIRS_KEY } from "./backup.js";
import { applyRestore, assertNoExchange, prepareRestore, restoreStatus } from "./restore.js";

/** Counts every change on the disk. From number `last` on, each one fails, as if the program had been killed there: nothing that comes after can clean up. */
const disk = vi.hoisted(() => ({ steps: 0, last: Infinity }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const step = <A extends unknown[], R>(change: (...args: A) => R) => (...args: A) => {
    if (++disk.steps >= disk.last) throw new Error("killed");
    return change(...args);
  };
  return { ...fs, mkdirSync: step(fs.mkdirSync), renameSync: step(fs.renameSync), rmdirSync: step(fs.rmdirSync), rmSync: step(fs.rmSync), writeFileSync: step(fs.writeFileSync) };
});

it("gets to the same end from a stop before any change on the disk, with the old workspace whole", async () => {
  const base = mkdtempSync(join(tmpdir(), "solum-crash-"));
  let stopped = 0, closed = 0;
  try {
    for (let last = 1; ; last++) {
      const workspace = join(base, `w${last}`), folder = join(base, `b${last}`);
      const page = (path: string, text: string) => { mkdirSync(dirname(join(workspace, path)), { recursive: true }); writeFileSync(join(workspace, path), text); };
      const db = new OneDb({ workspaceDir: workspace });
      const add = (id: string) => {
        db.createRecord({ id, type: "note", title: id, provenance: "user_direct" });
        return db.addAttachment({ name: `${id}.txt`, bytes: Buffer.from(id), recordId: id }).relativePath;
      };
      const then = add("then");
      page("memory-forest/a.md", "old");
      db.setSetting(PLUGIN_DIRS_KEY, { theirs: "/plugins/theirs" });
      const recordings = new Recordings(db), { lease } = recordings.start("then");
      recordings.add(lease, 0, new Uint8Array(32_000).fill(1));
      const permissions = new PermissionStore(db), file = (target: string) => ({ subject: { kind: "agent", id: "a" }, capability: "read_files", target }) as const;
      const { id: yes } = permissions.decide(file("/yes"), "always_allow");
      const { name } = await createBackup(db, folder);
      permissions.revoke(yes);
      permissions.decide(file("/no"), "deny");
      recordings.add(lease, 32_000, new Uint8Array(32_000).fill(2));
      db.setSetting(PLUGIN_DIRS_KEY, {});
      updateSettings(db, { connections: { mcpServerEnabled: false } });
      const since = add("since");
      page("memory-forest/a.md", "new");
      page("llm-wiki/w.md", "new");
      await prepareRestore(db, folder, name);
      db.close();

      Object.assign(disk, { steps: 0, last });
      const first = await applyRestore(workspace).catch((error: Error) => error.message);
      disk.last = Infinity;
      if (first === "killed") {
        stopped++;
        // Nothing else opens a workspace that is half the old and half the new one.
        const half = !restoreStatus(workspace)!.done && readdirSync(workspace).some((entry) => entry.startsWith("before-restore-"));
        if (half) { closed++; expect(() => assertNoExchange(workspace), `stop ${last}`).toThrow(/has started/); }
        expect(await applyRestore(workspace), `stop ${last}`).toMatchObject({ done: true });
      } else expect(first).toMatchObject({ done: true });

      // What the user has to be told is not lost with the program that found it.
      expect(restoreStatus(workspace), `stop ${last}`).toMatchObject({ done: true, pluginsLeftOut: ["theirs"], settingsKept: ["connections.mcpServerEnabled"] });
      const read = (dir: string, path: string) => (existsSync(join(dir, path)) ? readFileSync(join(dir, path), "utf8") : null);
      const ids = (dir: string) => {
        const opened = new OneDb({ workspaceDir: dir });
        expect(getSettings(opened).connections.mcpServerEnabled, dir).toBe(false);
        expect(new PermissionStore(opened).list().map(({ scope, mode }) => [scope, mode]), dir).toEqual([["/no", "deny"]]);
        try { return opened.listRecords({ type: "note" }).map(({ id }) => id).sort(); } finally { opened.close(); }
      };
      const asides = readdirSync(workspace).filter((entry) => entry.startsWith("before-restore-"));
      expect(asides, `stop ${last}`).toHaveLength(1);
      const aside = join(workspace, asides[0]!);
      expect([ids(workspace), read(workspace, then), read(workspace, since), read(workspace, "memory-forest/a.md"), read(workspace, "llm-wiki/w.md")], `stop ${last}`).toEqual([["then"], "then", null, "old", null]);
      expect([ids(aside), read(aside, then), read(aside, since), read(aside, "memory-forest/a.md"), read(aside, "llm-wiki/w.md")], `stop ${last}`).toEqual([["since", "then"], "then", "since", "new", "new"]);
      // A recording that was being made has the sound of its own database on either side.
      const heard = [workspace, aside].map((dir) => {
        const opened = new OneDb({ workspaceDir: dir }), { recordId, ms } = new Recordings(opened).state()!;
        try { return [ms, new Recordings(opened).end(recordId)!.attachments[0]!.sizeBytes]; } finally { opened.close(); }
      });
      expect(heard, `stop ${last}`).toEqual([[1000, 32_044], [2000, 64_044]]);
      if (first !== "killed") break;
    }
    // Every write of the state, every folder that moves out or in, and the clean-up.
    expect(stopped).toBeGreaterThan(14);
    expect(closed).toBeGreaterThan(9);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}, 60_000);
