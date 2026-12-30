import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recoveryStatus, setSafeMode } from "@solum/core";
import { afterEach, describe, expect, it } from "vitest";
import { acquireDaemonWorkspace } from "./daemonOwnership.js";

let dir: string;
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

const runPath = (ws: string) => join(ws, "recovery", "run.json");

describe("the daemon's ownership of a workspace", () => {
  it("marks the run while it owns the workspace, and removes the marker on release", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-owner-"));
    const ws = join(dir, "workspace");
    const release = await acquireDaemonWorkspace(ws);
    expect(JSON.parse(readFileSync(runPath(ws), "utf8"))).toMatchObject({ pid: process.pid, safeMode: false, uncleanShutdown: false });
    expect(recoveryStatus(ws, {})).toMatchObject({ running: true, uncleanShutdown: false, crashes: [] });
    release();
    expect(existsSync(runPath(ws))).toBe(false);
    expect(recoveryStatus(ws, {})).toMatchObject({ running: false, uncleanShutdown: false });
  });

  it("records a previous run that did not clean up, and carries safe mode into the run", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-owner-"));
    const ws = join(dir, "workspace");
    mkdirSync(join(ws, "recovery"), { recursive: true });
    writeFileSync(runPath(ws), JSON.stringify({ pid: 4242, startedAt: "2026-01-01T00:00:00.000Z", safeMode: false, uncleanShutdown: false }) + "\n");
    setSafeMode(ws, true, new Date("2026-01-02T00:00:00Z"));
    const release = await acquireDaemonWorkspace(ws);
    const status = recoveryStatus(ws, {});
    expect(status).toMatchObject({ running: true, uncleanShutdown: true, safeMode: { on: true, source: "file", requestedAt: "2026-01-02T00:00:00.000Z" } });
    expect(status.crashes).toEqual([{ at: expect.any(String), kind: "unclean_stop", pid: 4242, startedAt: "2026-01-01T00:00:00.000Z", stoppedAt: expect.any(String), safeMode: false }]);
    expect(JSON.parse(readFileSync(runPath(ws), "utf8"))).toMatchObject({ pid: process.pid, safeMode: true, uncleanShutdown: true });
    release();
    // Leaving safe mode is separate from a clean stop: the file stays until the user takes it away.
    expect(existsSync(join(ws, "recovery", "safe-mode.json"))).toBe(true);
  });

  it("refuses a second owner without touching the marker or crash log of the first", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-owner-"));
    const ws = join(dir, "workspace");
    const release = await acquireDaemonWorkspace(ws);
    const before = readFileSync(runPath(ws), "utf8");
    await expect(acquireDaemonWorkspace(ws)).rejects.toThrow("Another daemon owns this workspace.");
    expect(readFileSync(runPath(ws), "utf8")).toBe(before);
    expect(recoveryStatus(ws, {}).crashes).toEqual([]);
    release();
  });
});
