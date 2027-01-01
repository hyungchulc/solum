import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, mkdirSync, existsSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it as each } from "vitest";
import { surroundings } from "../../../../scripts/testing/stoppable.mjs";
import { Credentials, systemVault } from "./credentials.js";
import { KeychainVault, keychainAccount, type SecurityRun } from "./keychain.js";
import { StoreRefused } from "./passwordGate.js";

/** Only a Mac has this keychain, and the folder beside it is checked by file modes, which Windows does not have. */
const it = each.skipIf(process.platform === "win32");
const SERVICE = "com.solum.credentials";
const PATH = "/synthetic/keychain-db";

function fakeSecurity() {
  const items = new Map<string, string>(), calls: { args: string[]; input?: string }[] = [];
  let failAdd = false, failDelete = false, defaultPath = PATH;
  const key = (path: string, account: string) => `${path}|${account}`;
  const run: SecurityRun = (args, input) => {
    calls.push({ args, ...(input !== undefined && { input }) });
    if (args[0] === "default-keychain") return { status: 0, stdout: `    "${defaultPath}"\n`, stderr: "" };
    if (args[0] === "-i") {
      if (failAdd) return { status: 1, stdout: "", stderr: "denied" };
      const match = /^add-generic-password -U -s "([^"]+)" -a "([^"]+)" -X ([0-9a-f]+) "([^"]+)"\n$/.exec(input ?? "");
      if (!match || match[1] !== SERVICE) return { status: 1, stdout: "", stderr: "bad command" };
      items.set(key(match[4]!, match[2]!), Buffer.from(match[3]!, "hex").toString("utf8"));
      return { status: 0, stdout: "", stderr: "" };
    }
    if (args[0] === "find-generic-password") {
      const value = items.get(key(args.at(-1)!, args[args.indexOf("-a") + 1]!));
      return value === undefined ? { status: 44, stdout: "", stderr: "" } : { status: 0, stdout: value + "\n", stderr: "" };
    }
    if (args[0] === "delete-generic-password") {
      if (failDelete) return { status: 36, stdout: "", stderr: "busy" };
      return { status: items.delete(key(args.at(-1)!, args[args.indexOf("-a") + 1]!)) ? 0 : 44, stdout: "", stderr: "" };
    }
    return { status: 1, stdout: "", stderr: "unexpected" };
  };
  return { items, calls, run, setFailAdd: (value: boolean) => { failAdd = value; }, setFailDelete: (value: boolean) => { failDelete = value; }, setDefault: (path: string) => { defaultPath = path; } };
}

interface JournalItem { createdAt: number; keychain: string }
const entryDir = (workspace: string, folder = "credentials") => join(workspace, ".solum-keychain", folder);
const entryFile = (workspace: string, account: string, folder = "credentials") => join(entryDir(workspace, folder), `${account}.json`);
const readEntry = (workspace: string, account: string, folder = "credentials") => JSON.parse(readFileSync(entryFile(workspace, account, folder), "utf8")) as JournalItem;
const journal = (workspace: string, folder = "credentials") => {
  let names: string[] = [];
  try { names = readdirSync(entryDir(workspace, folder)); } catch { return {} as Record<string, JournalItem>; }
  return Object.fromEntries(names.filter((name) => !name.startsWith(".") && name.endsWith(".json"))
    .map((name) => [name.slice(0, -5), JSON.parse(readFileSync(join(entryDir(workspace, folder), name), "utf8")) as JournalItem])) as Record<string, JournalItem>;
};

let dir: string;
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

describe("macOS keychain vault", () => {
  it("round-trips ASCII, non-ASCII, newline and empty values without putting the value in arguments or the index", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keychain-"));
    const workspace = join(dir, "workspace"), fake = fakeSecurity(), vault = new KeychainVault(workspace, "credentials", fake.run);
    const accountOf = (name: string) => keychainAccount(workspace, "credentials", name);
    for (const [name, value] of [["token", "synthetic-ascii-token_123"], ["hangul", "한글 비밀 값"], ["lines", "first\nsecond"], ["emoji", "secret 🔐"], ["empty", ""]] as const) {
      await vault.set(name, value);
      expect(await vault.get(name)).toBe(value);
      expect(readFileSync(entryFile(workspace, accountOf(name)), "utf8")).not.toContain(value || "__never__");
      expect(readEntry(workspace, accountOf(name))).toMatchObject({ keychain: PATH });
      await vault.delete(name);
      expect(await vault.get(name)).toBeUndefined();
      expect(journal(workspace)).toEqual({});
    }
    for (const call of fake.calls.filter(({ args }) => args[0] === "-i")) {
      expect(call.args).toEqual(["-i"]);
      expect(call.input).toMatch(/^add-generic-password -U -s \"com\.solum\.credentials\" -a \"[a-z0-9-]+-credentials-(token|hangul|lines|emoji|empty)\" -X [0-9a-f]+ \"\/synthetic\/keychain-db\"\n$/);
      expect(call.input).not.toContain("synthetic-ascii-token_123");
      expect(call.input).not.toContain("한글");
    }
    expect(fake.calls.some(({ args }) => args[0] === "default-keychain")).toBe(true);
    expect(fake.calls.filter(({ args }) => args[0] === "find-generic-password").every(({ args }) => args.at(-1) === PATH)).toBe(true);
    expect(fake.calls.some(({ args }) => args[0] === "dump-keychain")).toBe(false);
  });

  it("canonicalizes symlinked workspaces, keeps workspaces and folders apart, and refuses oversized values first", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keychain-"));
    const real = join(dir, "real-workspace"), alias = join(dir, "alias");
    mkdirSync(real, { recursive: true });
    symlinkSync(real, alias);
    expect(keychainAccount(alias, "credentials", "token")).toBe(keychainAccount(real, "credentials", "token"));
    expect(keychainAccount(real, "credentials", "token")).not.toBe(keychainAccount(join(dir, "other"), "credentials", "token"));
    expect(keychainAccount(real, "credentials", "token")).not.toBe(keychainAccount(real, "credentials-mcp", "token"));
    expect(keychainAccount(real, "credentials-mcp", "token")).toMatch(/^[a-f0-9]{24}-credentials-mcp-token$/);

    const fake = fakeSecurity();
    await new Credentials(real, "credentials", new KeychainVault(real, "credentials", fake.run)).add("token", "via-real");
    expect(await new Credentials(alias, "credentials", new KeychainVault(alias, "credentials", fake.run)).get("token")).toBe("via-real");
    expect(await new Credentials(real, "credentials", new KeychainVault(real, "credentials", fake.run)).get("token")).toBe("via-real");
    expect(Object.keys(journal(real))).toEqual([keychainAccount(real, "credentials", "token")]);

    const bounded = fakeSecurity(), vault = new KeychainVault(real, "credentials", bounded.run);
    await expect(() => vault.set("big", "x".repeat(256 * 1024 + 1))).rejects.toThrow(/too long/);
    expect(bounded.calls).toHaveLength(0);
  });

  it("keeps a long value, such as the tokens of a sign-in, encrypted in a file that only the keychain opens", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keychain-"));
    const workspace = join(dir, "workspace"), fake = fakeSecurity(), vault = new KeychainVault(workspace, "credentials-mcp", fake.run), folder = entryDir(workspace, "credentials-mcp");
    const long = JSON.stringify({ access: "synthetic-access-".repeat(900), refresh: "갱신".repeat(400) }), account = (name: string) => keychainAccount(workspace, "credentials-mcp", name);
    const sealed = (name: string) => join(folder, readdirSync(folder).find((file) => file.startsWith(account(name)) && file.endsWith(".sealed")) ?? "none");
    // Around the longest that fits into a line of `security -i`, and far beyond it.
    for (const value of [...Array.from({ length: 200 }, (_, more) => "x".repeat(1800 + more)), long]) {
      await vault.set("tokens", value);
      expect(await vault.get("tokens")).toBe(value);
    }
    expect(fake.calls.every(({ input = "" }) => Buffer.byteLength(input) < 4096)).toBe(true);
    expect(readdirSync(folder).filter((name) => name !== ".lock").sort()).toEqual([expect.stringMatching(new RegExp(`^${account("tokens")}\\.[0-9a-f]{16}\\.sealed$`)), `${account("tokens")}.json`]);
    expect(statSync(sealed("tokens")).mode & 0o777).toBe(0o600);
    expect([readFileSync(sealed("tokens")), JSON.stringify([...fake.items])].some((text) => text.includes("synthetic-access"))).toBe(false);
    // A changed file, and the one of another item, are refused and not taken for something else.
    await vault.set("other", long + " ");
    const good = readFileSync(sealed("tokens")), bad = Buffer.from(good);
    bad[bad.length - 1]! ^= 1;
    for (const file of [bad, good.subarray(0, 20), Buffer.alloc(0), readFileSync(sealed("other"))]) {
      writeFileSync(sealed("tokens"), file);
      await expect(() => vault.get("tokens")).rejects.toThrow("not one that Solum saved");
    }
    writeFileSync(sealed("tokens"), good);
    expect(await vault.get("tokens")).toBe(long);
    // A short one in its place, removing it, and what a crash has left take the file along.
    await vault.set("tokens", "short");
    expect([await vault.get("tokens"), existsSync(sealed("tokens"))]).toEqual(["short", false]);
    await vault.tidy(["tokens"], new Date(Date.now() + 1000));
    expect([existsSync(sealed("other")), await vault.get("other")]).toEqual([false, undefined]);
    await vault.set("tokens", long); await vault.delete("tokens");
    expect([readdirSync(folder), fake.items.size]).toEqual([[".lock"], 0]);
  });

  it("fails closed on keychain errors, a foreign or malformed item, a damaged index entry, and a save that does not read back", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keychain-"));
    const workspace = join(dir, "workspace"), okDefault: SecurityRun = (args) => args[0] === "default-keychain" ? { status: 0, stdout: `"${PATH}"`, stderr: "" } : { status: 1, stdout: "", stderr: "" };
    const notFound = new KeychainVault(workspace, "credentials", (args) => args[0] === "default-keychain" ? { status: 0, stdout: `"${PATH}"`, stderr: "" } : { status: 51, stdout: "", stderr: "locked" });
    await expect(() => notFound.get("token")).rejects.toThrow(/cannot be read from the macOS keychain/);
    const foreign: SecurityRun = (args) => args[0] === "find-generic-password" ? { status: 0, stdout: "something-else\n", stderr: "" } : okDefault(args);
    await expect(() => new KeychainVault(workspace, "credentials", foreign).get("token")).rejects.toThrow(/not one that Solum saved/);
    for (const raw of ["v2:???", "v2:YR==", "v2:YQ", "v1:bad\u0001"]) {
      const malformed: SecurityRun = (args) => args[0] === "find-generic-password" ? { status: 0, stdout: raw + "\n", stderr: "" } : okDefault(args);
      await expect(() => new KeychainVault(workspace, "credentials", malformed).get("token")).rejects.toThrow(/not one that Solum saved/);
    }
    const ignoresWrite: SecurityRun = (args) => args[0] === "-i" ? { status: 0, stdout: "", stderr: "" } : args[0] === "default-keychain" ? { status: 0, stdout: `"${PATH}"`, stderr: "" } : { status: 44, stdout: "", stderr: "" };
    await expect(() => new KeychainVault(workspace, "credentials", ignoresWrite).set("token", "value")).rejects.toThrow(/could not be saved/);
    const deleteBroken: SecurityRun = (args) => args[0] === "default-keychain" ? { status: 0, stdout: `"${PATH}"`, stderr: "" } : { status: 36, stdout: "", stderr: "" };
    await expect(() => new KeychainVault(workspace, "credentials", deleteBroken).delete("token")).rejects.toThrow(/could not be removed/);
    const missing: SecurityRun = (args) => args[0] === "default-keychain" ? { status: 0, stdout: `"${PATH}"`, stderr: "" } : { status: 44, stdout: "", stderr: "" };
    await new KeychainVault(workspace, "credentials", missing).delete("token");
    const noDefault: SecurityRun = () => ({ status: 1, stdout: "", stderr: "nope" });
    await expect(() => new KeychainVault(workspace, "credentials", noDefault).get("token")).rejects.toThrow(/could not be reached/);

    // A damaged entry fails closed for that item and is left untouched by tidy; other names are not blocked.
    const corruptAccount = keychainAccount(workspace, "credentials", "orphan");
    mkdirSync(entryDir(workspace), { recursive: true });
    writeFileSync(entryFile(workspace, corruptAccount), "{not json", "utf8");
    const fake = fakeSecurity();
    fake.items.set(`${PATH}|${corruptAccount}`, "v1:old");
    const vault = new KeychainVault(workspace, "credentials", fake.run);
    await expect(() => vault.set("orphan", "value")).rejects.toThrow(/index cannot be read/);
    await expect(() => vault.get("orphan")).rejects.toThrow(/index cannot be read/);
    await vault.tidy([], new Date(Date.now() + 60_000));
    expect(fake.items.size).toBe(1);
    expect(readFileSync(entryFile(workspace, corruptAccount), "utf8")).toBe("{not json");
    await vault.set("new", "value");
    expect(fake.items.size).toBe(2);
    expect(readEntry(workspace, keychainAccount(workspace, "credentials", "new"))).toMatchObject({ keychain: PATH });
  });

  it("takes away only old, unused items this vault wrote, never other keychain items", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keychain-"));
    const workspace = join(dir, "workspace");
    let clock = Date.parse("2026-12-29T00:00:00Z");
    const fake = fakeSecurity(), vault = new KeychainVault(workspace, "credentials", fake.run, () => clock);
    const account = (name: string) => keychainAccount(workspace, "credentials", name);
    await vault.set("orphan", "left by a crash");
    await vault.set("live", "still used");
    clock += 2 * 60 * 60 * 1000;
    await vault.set("new-orphan", "just saved");
    // Other items in the same keychain, including another workspace's item with the same service, are not in our index.
    const otherWorkspace = keychainAccount(join(dir, "other"), "credentials", "orphan");
    fake.items.set(`${PATH}|${otherWorkspace}`, "v1:other-workspace");
    fake.items.set(`${PATH}|other-app`, "v1:not-solum");
    await vault.tidy(["live"], new Date(clock - 60 * 60 * 1000));
    expect(fake.items.has(`${PATH}|${account("orphan")}`)).toBe(false);
    expect(fake.items.has(`${PATH}|${account("live")}`)).toBe(true);
    expect(fake.items.has(`${PATH}|${account("new-orphan")}`)).toBe(true);
    expect(fake.items.has(`${PATH}|${otherWorkspace}`)).toBe(true);
    expect(fake.items.has(`${PATH}|other-app`)).toBe(true);
    expect(Object.keys(journal(workspace)).sort()).toEqual([account("live"), account("new-orphan")].sort());
    expect(journal(workspace)[account("live")]).toMatchObject({ keychain: PATH });
    expect(fake.calls.some(({ args }) => args[0] === "dump-keychain")).toBe(false);
  });

  it("keeps an item in the index when removal fails and tries again next time", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keychain-"));
    const workspace = join(dir, "workspace"), fake = fakeSecurity(), vault = new KeychainVault(workspace, "credentials", fake.run);
    await vault.set("orphan", "left");
    const account = keychainAccount(workspace, "credentials", "orphan");
    fake.setFailDelete(true);
    await expect(vault.tidy([], new Date(Date.now() + 60_000))).rejects.toThrow(StoreRefused);
    expect(fake.items.has(`${PATH}|${account}`)).toBe(true);
    expect(journal(workspace)[account]?.createdAt).toBeTypeOf("number");
    fake.setFailDelete(false);
    await vault.tidy([], new Date(Date.now() + 60_000));
    expect(fake.items.has(`${PATH}|${account}`)).toBe(false);
    expect(journal(workspace)).toEqual({});
  });

  it("keeps saved items and the index bound to the keychain they were written to when the default keychain changes", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keychain-"));
    const workspace = join(dir, "workspace"), A = "/synthetic/keychain-A", B = "/synthetic/keychain-B";
    const account = (name: string) => keychainAccount(workspace, "credentials", name);
    const fake = fakeSecurity();
    fake.setDefault(A);
    const oldVault = new KeychainVault(workspace, "credentials", fake.run, () => Date.now() - 2 * 60 * 60 * 1000);
    await oldVault.set("orphan-A", "left in A");
    await oldVault.set("token", "in A");
    fake.setDefault(B);
    const vaultB = new KeychainVault(workspace, "credentials", fake.run);
    // Reads and deletes follow the recorded explicit keychain, not the new default.
    expect(await vaultB.get("token")).toBe("in A");
    expect(await vaultB.get("missing")).toBeUndefined();
    await vaultB.set("token-b", "in B");
    expect(fake.items.has(`${B}|${account("token-b")}`)).toBe(true);
    expect(journal(workspace)[account("token")]).toMatchObject({ keychain: A });
    expect(journal(workspace)[account("token-b")]).toMatchObject({ keychain: B });
    // Tidy under default B still removes the old unused item from A, and leaves used items and the B item alone.
    await vaultB.tidy(["token"], new Date(Date.now() - 60 * 60 * 1000));
    expect(fake.items.has(`${A}|${account("orphan-A")}`)).toBe(false);
    expect(fake.items.has(`${A}|${account("token")}`)).toBe(true);
    expect(fake.items.has(`${B}|${account("token-b")}`)).toBe(true);
    expect(Object.keys(journal(workspace)).sort()).toEqual([account("token"), account("token-b")].sort());
    await vaultB.delete("token");
    expect(fake.items.has(`${A}|${account("token")}`)).toBe(false);
    expect(journal(workspace)[account("token")]).toBeUndefined();
    // Updating an existing item keeps it in its recorded keychain even when the default is another one.
    fake.setDefault(A);
    await new KeychainVault(workspace, "credentials", fake.run).set("token-b", "updated");
    expect(fake.items.get(`${B}|${account("token-b")}`)).toBe("v1:updated");
    expect(fake.items.has(`${A}|${account("token-b")}`)).toBe(false);
  });

  it("keeps both entries when two contexts interleave, and a write during tidy", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keychain-"));
    const workspace = join(dir, "workspace"), fake = fakeSecurity();
    const account = (name: string) => keychainAccount(workspace, "credentials", name);
    let inDefaultLookup = false;
    const interleaved: SecurityRun = async (args, input) => {
      if (args[0] === "default-keychain" && !inDefaultLookup) {
        inDefaultLookup = true;
        // Another process cannot write its own item while this one is waiting for the default keychain answer.
        await expect(() => new KeychainVault(workspace, "credentials", fake.run, Date.now, 0).set("b", "from B")).rejects.toThrow("being changed by another Solum");
        inDefaultLookup = false;
      }
      return fake.run(args, input);
    };
    await new KeychainVault(workspace, "credentials", interleaved).set("a", "from A");
    await new KeychainVault(workspace, "credentials", fake.run).set("b", "from B");
    expect(journal(workspace)[account("a")]).toMatchObject({ keychain: PATH });
    expect(journal(workspace)[account("b")]).toMatchObject({ keychain: PATH });
    expect(fake.items.get(`${PATH}|${account("a")}`)).toBe("v1:from A");
    expect(fake.items.get(`${PATH}|${account("b")}`)).toBe("v1:from B");
    expect(await new KeychainVault(workspace, "credentials", fake.run).get("b")).toBe("from B");

    // An old unused item is removed by tidy while another process wants to write a new one, which gets its turn after that.
    await new KeychainVault(workspace, "credentials", fake.run, () => Date.now() - 2 * 60 * 60 * 1000).set("old-orphan", "old");
    let wroteDuringTidy = false;
    const tidyRun: SecurityRun = async (args, input) => {
      if (args[0] === "delete-generic-password" && !wroteDuringTidy) {
        wroteDuringTidy = true;
        await expect(() => new KeychainVault(workspace, "credentials", fake.run, Date.now, 0).set("written-during-tidy", "fresh")).rejects.toThrow("being changed by another Solum");
      }
      return fake.run(args, input);
    };
    await new KeychainVault(workspace, "credentials", tidyRun).tidy([], new Date(Date.now() - 60 * 60 * 1000));
    expect(wroteDuringTidy).toBe(true);
    await new KeychainVault(workspace, "credentials", fake.run).set("written-during-tidy", "fresh");
    expect(fake.items.has(`${PATH}|${account("old-orphan")}`)).toBe(false);
    expect(journal(workspace)[account("old-orphan")]).toBeUndefined();
    expect(journal(workspace)[account("written-during-tidy")]).toMatchObject({ keychain: PATH });
    expect(fake.items.get(`${PATH}|${account("written-during-tidy")}`)).toBe("v1:fresh");
  });
});

describe("Credentials with and without the keychain", () => {
  each("keeps a spawned test daemon off the OS credential store even without Vitest's environment", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-test-daemon-"));
    // An existing index selects the OS store even on headless Linux and Windows without PowerShell.
    mkdirSync(join(dir, ".solum-keyring", "credentials"), { recursive: true, mode: 0o700 });
    for (const platform of ["darwin", "linux", "win32"]) {
      expect(await systemVault(dir, "credentials", platform, {}), platform).toBeDefined();
      expect(await systemVault(dir, "credentials", platform, surroundings), platform).toBeUndefined();
    }
  });

  it("stores in the keychain, cleans up old unused items through removeUnused, and leaves no password file in the workspace", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keychain-"));
    const workspace = join(dir, "workspace"), fake = fakeSecurity();
    const vault = new KeychainVault(workspace, "credentials", fake.run), credentials = new Credentials(workspace, "credentials", vault);
    await credentials.add("messenger-token", "synthetic-secret-value");
    expect(await credentials.get("messenger-token")).toBe("synthetic-secret-value");
    expect(existsSync(join(workspace, "credentials"))).toBe(false);
    expect(fake.items.size).toBe(1);
    expect(readFileSync(entryFile(workspace, keychainAccount(workspace, "credentials", "messenger-token")), "utf8")).not.toContain("synthetic-secret-value");
    await credentials.removeUnused([]);
    expect(fake.items.size).toBe(1); // new, kept until it is older than the grace time
    await vault.tidy([], new Date(Date.now() + 2 * 60 * 60 * 1000));
    expect(fake.items.size).toBe(0);
    // An entry written two hours ago is removed by removeUnused when the database no longer refers to it.
    const oldVault = new KeychainVault(workspace, "credentials", fake.run, () => Date.now() - 2 * 60 * 60 * 1000);
    await new Credentials(workspace, "credentials", oldVault).add("orphan", "left by a crash");
    expect(fake.items.size).toBe(1);
    await credentials.removeUnused([]);
    expect(fake.items.size).toBe(0);
    await credentials.add("messenger-token", "synthetic-secret-value");
    await credentials.delete("messenger-token");
    expect(await credentials.get("messenger-token")).toBeUndefined();
    expect(fake.items.size).toBe(0);
  });

  it("moves a password saved as a file into the keychain on first read, and keeps the file when the save fails", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keychain-"));
    const workspace = join(dir, "workspace"), fake = fakeSecurity(), file = join(workspace, "credentials", "old-token");
    mkdirSync(join(workspace, "credentials"), { recursive: true, mode: 0o700 });
    writeFileSync(file, "legacy-secret", { mode: 0o600 });
    const credentials = new Credentials(workspace, "credentials", new KeychainVault(workspace, "credentials", fake.run));
    expect(await credentials.get("old-token")).toBe("legacy-secret");
    expect(existsSync(file)).toBe(false);
    expect(await credentials.get("old-token")).toBe("legacy-secret");
    expect([...fake.items.values()]).toEqual(["v1:legacy-secret"]);
    expect(journal(workspace)[keychainAccount(workspace, "credentials", "old-token")]?.createdAt).toBeTypeOf("number");

    const other = join(workspace, "credentials-mcp");
    mkdirSync(other, { recursive: true, mode: 0o700 });
    writeFileSync(join(other, "other-token"), "kept-until-saved", { mode: 0o600 });
    const failing = new KeychainVault(workspace, "credentials-mcp", (args) => args[0] === "default-keychain" ? { status: 0, stdout: `"${PATH}"`, stderr: "" } : args[0] === "-i" ? { status: 1, stdout: "", stderr: "denied" } : { status: 44, stdout: "", stderr: "" });
    const second = new Credentials(workspace, "credentials-mcp", failing);
    await expect(() => second.get("other-token")).rejects.toThrow(/could not be saved/);
    expect(readFileSync(join(other, "other-token"), "utf8")).toBe("kept-until-saved");
  });

  it("replaces a legacy file when adding, fails closed, and uses files only off macOS or under test", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keychain-"));
    const fake = fakeSecurity(), workspace = join(dir, "workspace");
    mkdirSync(join(workspace, "credentials"), { recursive: true, mode: 0o700 });
    writeFileSync(join(workspace, "credentials", "token"), "old", { mode: 0o600 });
    const credentials = new Credentials(workspace, "credentials", new KeychainVault(workspace, "credentials", fake.run));
    await credentials.add("token", "new value");
    expect(await credentials.get("token")).toBe("new value");
    expect(existsSync(join(workspace, "credentials", "token"))).toBe(false);

    const failing = new Credentials(workspace, "credentials-mcp", new KeychainVault(workspace, "credentials-mcp", (args) => args[0] === "default-keychain" ? { status: 0, stdout: `"${PATH}"`, stderr: "" } : { status: 1, stdout: "", stderr: "denied" }));
    await expect(() => failing.add("token", "secret")).rejects.toThrow(/could not be saved/);
    expect(existsSync(join(workspace, "credentials-mcp", "token"))).toBe(false);

    expect(await systemVault(workspace, "credentials", "darwin", {})).toBeInstanceOf(KeychainVault);
    expect(await systemVault(workspace, "credentials", "darwin", { NODE_ENV: "test" })).toBeUndefined();
    expect(await systemVault(workspace, "credentials", "darwin", { VITEST: "true" })).toBeUndefined();
    expect(await systemVault(workspace, "credentials", "darwin", { SOLUM_CREDENTIALS: "file" })).toBeUndefined();
    expect(await systemVault(workspace, "credentials", "linux", {})).toBeUndefined();
    expect(await systemVault(workspace, "credentials", "win32", {})).toBeUndefined();
    // Without a vault the private file is used as before.
    const file = new Credentials(workspace, "credentials-file");
    await file.add("token", "file-secret");
    expect(await file.get("token")).toBe("file-secret");
    expect(readFileSync(join(workspace, "credentials-file", "token"), "utf8")).toBe("file-secret");
  });
});
