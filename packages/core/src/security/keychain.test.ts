import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Credentials, systemVault } from "./credentials.js";
import { KeychainVault, keychainAccount, type SecurityRun } from "./keychain.js";

const SERVICE = "com.solum.credentials";
const PATH = "/synthetic/keychain-db";

function fakeSecurity() {
  const items = new Map<string, { stored: string; cdat: string }>(), calls: { args: string[]; input?: string }[] = [];
  const now = () => new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14) + "Z";
  let stamp = now();
  const key = (path: string, account: string) => `${path}|${SERVICE}|${account}`;
  const run: SecurityRun = (args, input) => {
    calls.push({ args, ...(input !== undefined && { input }) });
    if (args[0] === "default-keychain") return { status: 0, stdout: `    "${PATH}"\n`, stderr: "" };
    if (args[0] === "-i") {
      const match = /^add-generic-password -U -s "([^"]+)" -a "([^"]+)" -X ([0-9a-f]+) "([^"]+)"\n$/.exec(input ?? "");
      if (!match || match[1] !== SERVICE) return { status: 0, stdout: "", stderr: "bad command" };
      items.set(key(match[4]!, match[2]!), { stored: Buffer.from(match[3]!, "hex").toString("utf8"), cdat: stamp });
      return { status: 0, stdout: "", stderr: "" };
    }
    if (args[0] === "find-generic-password") {
      const value = items.get(key(args.at(-1)!, args[args.indexOf("-a") + 1]!))?.stored;
      return value === undefined ? { status: 44, stdout: "", stderr: "" } : { status: 0, stdout: value + "\n", stderr: "" };
    }
    if (args[0] === "delete-generic-password") return { status: items.delete(key(args.at(-1)!, args[args.indexOf("-a") + 1]!)) ? 0 : 44, stdout: "", stderr: "" };
    if (args[0] === "dump-keychain") {
      // Like the real tool: one keychain header, then a block per item (metadata only, no values).
      const blocks = [...items.entries()].filter(([k]) => k.startsWith(args[1] + "|")).map(([k, value]) => {
        const [, service, account] = k.split("|");
        return `version: 512\nclass: "genp"\nattributes:\n    0x00000007 <blob>="${account}"\n    "acct"<blob>="${account}"\n    "cdat"<timedate>=0x313233  "${value.cdat}\\000"\n    "svce"<blob>="${service}"\n`;
      });
      blocks.push(`version: 512\nclass: "genp"\nattributes:\n    "acct"<blob>="other-app"\n    "cdat"<timedate>  "20200101000000Z"\n    "svce"<blob>="com.example.other"\n`);
      blocks.push(`version: 512\nclass: "inet"\nattributes:\n    "acct"<blob>="${keychainAccount("/made up/workspace", "credentials", "not-generic")}"\n    "cdat"<timedate>  "20200101000000Z"\n    "svce"<blob>="${SERVICE}"\n`);
      return { status: 0, stdout: `keychain: "${args[1]}"\n` + blocks.join(""), stderr: "" };
    }
    return { status: 1, stdout: "", stderr: "" };
  };
  return { items, calls, run, setStamp: (value: string) => { stamp = value; } };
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
      expect(call.input).toMatch(/^add-generic-password -U -s "com\.solum\.credentials" -a "[a-z0-9-]+-credentials-(token|hangul|lines|emoji|empty)" -X [0-9a-f]+ "\/synthetic\/keychain-db"\n$/);
      expect(call.input).not.toContain("synthetic-ascii-token_123");
      expect(call.input).not.toContain("한글");
    }
    expect(fake.calls.some(({ args }) => args[0] === "default-keychain")).toBe(true);
    expect(fake.calls.filter(({ args }) => args[0] === "find-generic-password").every(({ args }) => args.at(-1) === PATH)).toBe(true);
  });

  it("canonicalizes symlinked workspaces, keeps workspaces and folders apart, and refuses oversized values first", () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keychain-"));
    const real = join(dir, "real-workspace"), alias = join(dir, "alias");
    mkdirSync(real, { recursive: true });
    symlinkSync(real, alias);
    expect(keychainAccount(alias, "credentials", "token")).toBe(keychainAccount(real, "credentials", "token"));
    expect(keychainAccount(real, "credentials", "token")).not.toBe(keychainAccount(join(dir, "other"), "credentials", "token"));
    expect(keychainAccount(real, "credentials", "token")).not.toBe(keychainAccount(real, "credentials-mcp", "token"));
    expect(keychainAccount(real, "credentials-mcp", "token")).toMatch(/^[a-f0-9]{24}-credentials-mcp-token$/);

    const fake = fakeSecurity();
    new Credentials(real, "credentials", new KeychainVault(real, "credentials", fake.run)).add("token", "via-real");
    expect(new Credentials(alias, "credentials", new KeychainVault(alias, "credentials", fake.run)).get("token")).toBe("via-real");
    expect(new Credentials(real, "credentials", new KeychainVault(real, "credentials", fake.run)).get("token")).toBe("via-real");

    const bounded = fakeSecurity(), vault = new KeychainVault(real, "credentials", bounded.run);
    expect(() => vault.set("big", "x".repeat(3000))).toThrow(/too long/);
    expect(bounded.calls).toHaveLength(0);
  });

  it("fails closed on keychain errors, a foreign or malformed item and a save that does not read back", () => {
    const notFound = new KeychainVault("/w", "credentials", (args) => args[0] === "default-keychain" ? { status: 0, stdout: `"${PATH}"`, stderr: "" } : { status: 51, stdout: "", stderr: "locked" });
    expect(() => notFound.get("token")).toThrow(/cannot be read from the macOS keychain/);
    const foreign: SecurityRun = (args) => args[0] === "find-generic-password" ? { status: 0, stdout: "something-else\n", stderr: "" } : args[0] === "default-keychain" ? { status: 0, stdout: `"${PATH}"`, stderr: "" } : { status: 1, stdout: "", stderr: "" };
    expect(() => new KeychainVault("/w", "credentials", foreign).get("token")).toThrow(/not one that Solum saved/);
    for (const raw of ["v2:???", "v2:YR==", "v2:YQ", "v1:bad\u0001"]) {
      const malformed: SecurityRun = (args) => args[0] === "find-generic-password" ? { status: 0, stdout: raw + "\n", stderr: "" } : args[0] === "default-keychain" ? { status: 0, stdout: `"${PATH}"`, stderr: "" } : { status: 1, stdout: "", stderr: "" };
      expect(() => new KeychainVault("/w", "credentials", malformed).get("token")).toThrow(/not one that Solum saved/);
    }
    const ignoresWrite: SecurityRun = (args) => args[0] === "-i" ? { status: 0, stdout: "", stderr: "" } : args[0] === "default-keychain" ? { status: 0, stdout: `"${PATH}"`, stderr: "" } : { status: 44, stdout: "", stderr: "" };
    expect(() => new KeychainVault("/w", "credentials", ignoresWrite).set("token", "value")).toThrow(/could not be saved/);
    const deleteBroken: SecurityRun = (args) => args[0] === "default-keychain" ? { status: 0, stdout: `"${PATH}"`, stderr: "" } : { status: 36, stdout: "", stderr: "" };
    expect(() => new KeychainVault("/w", "credentials", deleteBroken).delete("token")).toThrow(/could not be removed/);
    const missing: SecurityRun = (args) => args[0] === "default-keychain" ? { status: 0, stdout: `"${PATH}"`, stderr: "" } : { status: 44, stdout: "", stderr: "" };
    expect(() => new KeychainVault("/w", "credentials", missing).delete("token")).not.toThrow();
    const noDefault: SecurityRun = () => ({ status: 1, stdout: "", stderr: "nope" });
    expect(() => new KeychainVault("/w", "credentials", noDefault).get("token")).toThrow(/could not be reached/);
  });

  it("takes away only old, unused items of this workspace and folder, never other items", () => {
    const fake = fakeSecurity(), workspace = "/made up/workspace", vault = new KeychainVault(workspace, "credentials", fake.run);
    const account = (name: string) => keychainAccount(workspace, "credentials", name);
    const otherWorkspace = keychainAccount("/made up/other", "credentials", "orphan");
    fake.setStamp("20261229000000Z");
    vault.set("orphan", "left by a crash");
    vault.set("live", "still used");
    fake.setStamp("20991231235959Z");
    vault.set("new-orphan", "just saved");
    fake.items.set(`${PATH}|${SERVICE}|${otherWorkspace}`, { stored: "v1:other-workspace", cdat: "20200101000000Z" });
    fake.items.set(`${PATH}|com.example.other|other-app`, { stored: "v1:not-solum", cdat: "20200101000000Z" });
    expect(fake.items.has(`${PATH}|${SERVICE}|${account("orphan")}`)).toBe(true);
    vault.tidy(["live"], new Date("2026-12-29T02:00:00Z"));
    expect(fake.items.has(`${PATH}|${SERVICE}|${account("orphan")}`)).toBe(false);
    expect(fake.items.has(`${PATH}|${SERVICE}|${account("live")}`)).toBe(true);
    expect(fake.items.has(`${PATH}|${SERVICE}|${account("new-orphan")}`)).toBe(true);
    expect(fake.items.has(`${PATH}|${SERVICE}|${otherWorkspace}`)).toBe(true);
    expect(fake.items.has(`${PATH}|com.example.other|other-app`)).toBe(true);
    expect(fake.items.size).toBe(4);
  });
});

describe("Credentials with and without the keychain", () => {
  it("stores in the keychain, cleans up older unused items, and leaves no file in the workspace", () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keychain-"));
    const fake = fakeSecurity(), workspace = join(dir, "workspace");
    const vault = new KeychainVault(workspace, "credentials", fake.run), credentials = new Credentials(workspace, "credentials", vault);
    credentials.add("messenger-token", "synthetic-secret-value");
    expect(credentials.get("messenger-token")).toBe("synthetic-secret-value");
    expect(existsSync(join(workspace, "credentials"))).toBe(false);
    expect(fake.items.size).toBe(1);
    credentials.removeUnused([]);
    expect(fake.items.size).toBe(1); // new, kept until it is older than the grace time
    vault.tidy([], new Date(Date.now() + 2 * 60 * 60 * 1000));
    expect(fake.items.size).toBe(0);
    credentials.add("messenger-token", "synthetic-secret-value");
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
    expect([...fake.items.values()].map(({ stored }) => stored)).toEqual(["v1:legacy-secret"]);

    const other = join(workspace, "credentials-mcp");
    mkdirSync(other, { recursive: true, mode: 0o700 });
    writeFileSync(join(other, "other-token"), "kept-until-saved", { mode: 0o600 });
    const failing = new KeychainVault(workspace, "credentials-mcp", (args) => args[0] === "default-keychain" ? { status: 0, stdout: `"${PATH}"`, stderr: "" } : args[0] === "-i" ? { status: 1, stdout: "", stderr: "denied" } : { status: 44, stdout: "", stderr: "" });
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

    const failing = new Credentials(workspace, "credentials-mcp", new KeychainVault(workspace, "credentials-mcp", (args) => args[0] === "default-keychain" ? { status: 0, stdout: `"${PATH}"`, stderr: "" } : { status: 1, stdout: "", stderr: "denied" }));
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
