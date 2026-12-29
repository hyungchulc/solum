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

// Such as an external drive that has no file modes.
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

it.skipIf(process.platform === "win32")("calls a new database private, whether or not the mode can be changed later", () => {
  vi.mocked(chmodSync).mockImplementation(() => {});
  const db = new OneDb({ workspaceDir: dir });
  expect(db.rights).toBe("private");
  db.close();
});

const USER_SID = "S-1-5-21-1111111111-2222222222-3333333333-1001";
const aclOutput = (path: string, extra = "") => `${path} *S-1-5-18:(OI)(CI)(F)\n    *S-1-5-32-544:(OI)(CI)(F)\n    *${USER_SID}:(OI)(CI)(F)\n${extra}`;

it("reads the Windows access list of the database instead of file modes", () => {
  let shared = false;
  const run = (program: string, args: string[]) => program.endsWith("icacls.exe") && args[1] === "/sid"
    ? { status: 0, stdout: aclOutput(args[0]!, shared ? "    *S-1-5-32-545:(I)(OI)(CI)(RX)\n" : ""), stderr: "" }
    : { status: 1, stdout: "", stderr: "" };
  const options = { platform: "win32" as const, run, userSid: USER_SID, systemRoot: "C:\\Windows" };
  const first = new OneDb({ workspaceDir: dir, acl: options });
  expect(first.rights).toBe("private");
  first.close();
  expect(chmodSync).not.toHaveBeenCalled();

  shared = true;
  const second = new OneDb({ workspaceDir: dir, acl: options });
  expect(second.rights).toBe("shared");
  second.close();
});

it("says the Windows rights are unknown when the access list cannot be read", () => {
  const run = () => ({ status: 1, stdout: "", stderr: "denied" });
  const db = new OneDb({ workspaceDir: dir, acl: { platform: "win32", run, userSid: USER_SID } });
  expect(db.rights).toBe("unknown");
  db.close();
});
