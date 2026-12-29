import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Credentials, systemVault } from "./credentials.js";
import { KeychainVault, keychainAccount, type SecurityRun } from "./keychain.js";

const SERVICE = "com.solum.credentials";

function fakeSecurity() {
  const items = new Map<string, string>(), calls: { args: string[]; input?: string }[] = [];
  const run: SecurityRun = (args, input) => {
    calls.push({ args, ...(input !== undefined && { input }) });
    if (args[0] === "-i") {
      const match = /^add-generic-password -U -s "([^"]+)" -a "([^"]+)" -X ([0-9a-f]+)\n$/.exec(input ?? "");
      if (!match) return { status: 0, stdout: "", stderr: "bad command" };
      items.set(`${match[1]}:${match[2]}`, Buffer.from(match[3]!, "hex").toString("utf8"));
      return { status: 0, stdout: "", stderr: "" };
    }
    if (args[0] === "find-generic-password") {
      const value = items.get(`${args[args.indexOf("-s") + 1]}:${args[args.indexOf("-a") + 1]}`);
      return value === undefined ? { status: 44, stdout: "", stderr: "" } : { status: 0, stdout: value + "\n", stderr: "" };
    }
    if (args[0] === "delete-generic-password") return { status: items.delete(`${args[args.indexOf("-s") + 1]}:${args[args.indexOf("-a") + 1]}`) ? 0 : 44, stdout: "", stderr: "" };
    return { status: 1, stdout: "", stderr: "" };
  };
  return { items, calls, run };
}

let dir: string;
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

describe("macOS keychain vault", () => {
  it("round-trips ASCII, non-ASCII, newline and empty values without putting the value in process arguments", () => {
    const fake = fakeSecurity(), vault = new KeychainVault("/made up/workspace", "credentials", fake.run);
    for (const [name, value] of [["token", "synthetic-ascii-token_123"], ["hangul", "한글 비밀 값"], ["lines", "first\nsecond"], ["emoji", "secret 🔐"], ["empty", ""]] as const) {
      vault.set(name, value);
      expect(vault.get(name)).toBe(value);
      vault.delete(name);
      expect(vault.get(name)).toBeUndefined();
    }
    for (const call of fake.calls.filter(({ args }) => args[0] === "-i")) {
      expect(call.args).toEqual(["-i"]);
      expect(call.input).toMatch(/^add-generic-password -U -s "com\.solum\.credentials" -a "[a-z0-9-]+-credentials-(token|hangul|lines|emoji|empty)" -X [0-9a-f]+\n$/);
      expect(call.input).not.toContain("synthetic-ascii-token_123");
      expect(call.input).not.toContain("한글");
    }
  });

  it("keeps workspaces and folders apart and refuses oversized values before running security", () => {
    expect(keychainAccount("/made up/a", "credentials", "token")).not.toBe(keychainAccount("/made up/b", "credentials", "token"));
    expect(keychainAccount("/made up/a", "credentials", "token")).not.toBe(keychainAccount("/made up/a", "credentials-mcp", "token"));
    expect(keychainAccount("/made up/a", "credentials-mcp", "token")).toMatch(/^[a-f0-9]{24}-credentials-mcp-token$/);
    const fake = fakeSecurity(), vault = new KeychainVault("/made up/workspace", "credentials", fake.run);
    expect(() => vault.set("big", "x".repeat(3000))).toThrow(/too long/);
    expect(fake.calls).toHaveLength(0);
  });

  it("fails closed on keychain errors, a foreign item and a save that does not read back", () => {
    const notFound = new KeychainVault("/w", "credentials", () => ({ status: 51, stdout: "", stderr: "locked" }));
    expect(() => notFound.get("token")).toThrow(/cannot be read from the macOS keychain/);
    const foreign: SecurityRun = (args) => args[0] === "find-generic-password" ? { status: 0, stdout: "something-else\n", stderr: "" } : { status: 1, stdout: "", stderr: "" };
    expect(() => new KeychainVault("/w", "credentials", foreign).get("token")).toThrow(/not one that Solum saved/);
    const ignoresWrite: SecurityRun = (args) => args[0] === "-i" ? { status: 0, stdout: "", stderr: "" } : { status: 44, stdout: "", stderr: "" };
    expect(() => new KeychainVault("/w", "credentials", ignoresWrite).set("token", "value")).toThrow(/could not be saved/);
    const deleteBroken: SecurityRun = () => ({ status: 36, stdout: "", stderr: "" });
    expect(() => new KeychainVault("/w", "credentials", deleteBroken).delete("token")).toThrow(/could not be removed/);
    const missing: SecurityRun = () => ({ status: 44, stdout: "", stderr: "" });
    expect(() => new KeychainVault("/w", "credentials", missing).delete("token")).not.toThrow();
  });
});

describe("Credentials with and without the keychain", () => {
  it("stores in the keychain and leaves no file in the workspace", () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keychain-"));
    const fake = fakeSecurity(), workspace = join(dir, "workspace");
    const credentials = new Credentials(workspace, "credentials", new KeychainVault(workspace, "credentials", fake.run));
    credentials.add("messenger-token", "synthetic-secret-value");
    expect(credentials.get("messenger-token")).toBe("synthetic-secret-value");
    expect(existsSync(join(workspace, "credentials"))).toBe(false);
    expect(fake.items.size).toBe(1);
    credentials.delete("messenger-token");
    expect(credentials.get("messenger-token")).toBeUndefined();
    expect(fake.items.size).toBe(0);
  });

  it("moves a password saved as a file into the keychain on first read, and keeps the file when the save fails", () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keychain-"));
    const fake = fakeSecurity(), workspace = join(dir, "workspace"), file = join(workspace, "credentials", "old-token");
    mkdirSync(join(workspace, "credentials"), { recursive: true, mode: 0o700 });
    writeFileSync(file, "legacy-secret", { mode: 0o600 });
    const credentials = new Credentials(workspace, "credentials", new KeychainVault(workspace, "credentials", fake.run));
    expect(credentials.get("old-token")).toBe("legacy-secret");
    expect(existsSync(file)).toBe(false);
    expect(credentials.get("old-token")).toBe("legacy-secret");
    expect([...fake.items.values()]).toEqual(["v1:legacy-secret"]);

    const other = join(workspace, "credentials-mcp");
    mkdirSync(other, { recursive: true, mode: 0o700 });
    writeFileSync(join(other, "other-token"), "kept-until-saved", { mode: 0o600 });
    const failing = new KeychainVault(workspace, "credentials-mcp", (args) => args[0] === "-i" ? { status: 1, stdout: "", stderr: "denied" } : { status: 44, stdout: "", stderr: "" });
    const second = new Credentials(workspace, "credentials-mcp", failing);
    expect(() => second.get("other-token")).toThrow(/could not be saved/);
    expect(readFileSync(join(other, "other-token"), "utf8")).toBe("kept-until-saved");
  });

  it("replaces a legacy file when adding, fails closed, and uses files only off macOS or under test", () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keychain-"));
    const fake = fakeSecurity(), workspace = join(dir, "workspace");
    mkdirSync(join(workspace, "credentials"), { recursive: true, mode: 0o700 });
    writeFileSync(join(workspace, "credentials", "token"), "old", { mode: 0o600 });
    const credentials = new Credentials(workspace, "credentials", new KeychainVault(workspace, "credentials", fake.run));
    credentials.add("token", "new value");
    expect(credentials.get("token")).toBe("new value");
    expect(existsSync(join(workspace, "credentials", "token"))).toBe(false);

    const failing = new Credentials(workspace, "credentials-mcp", new KeychainVault(workspace, "credentials-mcp", () => ({ status: 1, stdout: "", stderr: "denied" })));
    expect(() => failing.add("token", "secret")).toThrow(/could not be saved/);
    expect(existsSync(join(workspace, "credentials-mcp", "token"))).toBe(false);

    expect(systemVault(workspace, "credentials", "darwin", {})).toBeInstanceOf(KeychainVault);
    expect(systemVault(workspace, "credentials", "darwin", { NODE_ENV: "test" })).toBeUndefined();
    expect(systemVault(workspace, "credentials", "darwin", { VITEST: "true" })).toBeUndefined();
    expect(systemVault(workspace, "credentials", "darwin", { SOLUM_CREDENTIALS: "file" })).toBeUndefined();
    expect(systemVault(workspace, "credentials", "linux", {})).toBeUndefined();
    expect(systemVault(workspace, "credentials", "win32", {})).toBeUndefined();
    // Without a vault the private file is used as before.
    const file = new Credentials(workspace, "credentials-file");
    file.add("token", "file-secret");
    expect(file.get("token")).toBe("file-secret");
    expect(readFileSync(join(workspace, "credentials-file", "token"), "utf8")).toBe("file-secret");
  });
});
