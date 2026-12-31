import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OneDb } from "./oneDb.js";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, chmodSync: vi.fn(fs.chmodSync) };
});

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-rights-"));
});

afterEach(() => {
  vi.mocked(chmodSync).mockReset();
  rmSync(dir, { recursive: true, force: true });
});

// Such as an external drive that has no file modes. Windows has none anywhere (#239).
it.skipIf(process.platform === "win32").each([
  ["refuses the mode", () => { throw Object.assign(new Error("Not permitted"), { code: "EPERM" }); }],
  ["ignores the mode", () => {}],
])("says that others can read the database on a drive that %s", (_name, chmod) => {
  writeFileSync(join(dir, "solum.db"), "", { mode: 0o644 });
  vi.mocked(chmodSync).mockImplementation(chmod);
  const db = new OneDb({ workspaceDir: dir });
  expect(db.rights).toBe("shared");
  db.close();
});

// Windows has no file modes. Who may read a file there is #239.
it.skipIf(process.platform === "win32")("calls a new database private, whether or not the mode can be changed later", () => {
  vi.mocked(chmodSync).mockImplementation(() => {});
  const db = new OneDb({ workspaceDir: dir });
  expect(db.rights).toBe("private");
  db.close();
});
