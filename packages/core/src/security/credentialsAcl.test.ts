import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Credentials } from "./credentials.js";
import type { AclRun } from "./windowsAcl.js";

const USER_SID = "S-1-5-21-1111111111-2222222222-3333333333-1001";

let dir: string;
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

const aclRun = (shared: boolean): AclRun => (_program, args) => args[1] === "/sid"
  ? {
    status: 0,
    stdout: `${args[0]} *S-1-5-18:(OI)(CI)(F)\n    *S-1-5-32-544:(OI)(CI)(F)\n    *${USER_SID}:(OI)(CI)(F)\n${shared ? "    *S-1-1-0:(R)\n" : ""}`,
    stderr: "",
  }
  : { status: 1, stdout: "", stderr: "" };

describe("Windows access list for saved passwords", () => {
  it("saves a password in a private file and refuses a file that other accounts can read", () => {
    dir = mkdtempSync(join(tmpdir(), "solum-credentials-acl-"));
    const privateStore = new Credentials(dir, "credentials", undefined, { platform: "win32", userSid: USER_SID, run: aclRun(false), systemRoot: "C:\\Windows" });
    privateStore.add("token", "synthetic-secret");
    expect(privateStore.get("token")).toBe("synthetic-secret");

    const sharedStore = new Credentials(dir, "shared", undefined, { platform: "win32", userSid: USER_SID, run: aclRun(true), systemRoot: "C:\\Windows" });
    expect(() => sharedStore.add("token", "synthetic-secret")).toThrow(/lets other accounts read it/);
    expect(existsSync(join(dir, "shared", "token"))).toBe(false);
  });

  it("refuses to save when the access list cannot be read", () => {
    dir = mkdtempSync(join(tmpdir(), "solum-credentials-acl-"));
    const store = new Credentials(dir, "credentials", undefined, { platform: "win32", userSid: USER_SID, run: () => ({ status: 1, stdout: "", stderr: "denied" }) });
    expect(() => store.add("token", "synthetic-secret")).toThrow(/lets other accounts read it/);
  });

  it("keeps the file mode check on other systems", () => {
    dir = mkdtempSync(join(tmpdir(), "solum-credentials-acl-"));
    const store = new Credentials(dir, "credentials", undefined, { platform: "linux" });
    store.add("token", "synthetic-secret");
    expect(store.get("token")).toBe("synthetic-secret");
  });
});
