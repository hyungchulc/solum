import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it as each } from "vitest";
import { Credentials, systemVault } from "./credentials.js";
import { KeychainVault, keychainAccount } from "./keychain.js";
import { PasswordsLocked, StoreRefused } from "./passwordGate.js";
import { SecretServiceVault, hasKeyringIndex, secretServiceAvailable, type SecretToolRun } from "./secretService.js";

/** Only a Linux desktop has this keyring, and the folder beside it is checked by file modes, which Windows does not have. */
const it = each.skipIf(process.platform === "win32") as typeof each;
const SERVICE = "com.solum.credentials";

function fakeSecretTool() {
  const items = new Map<string, string>(), calls: { args: string[]; input?: string }[] = [];
  let failLookup = false, failStore = false, failClear = false, failSearch = false, ignoreStore = false, locked = false, missingClearFails = false;
  const run: SecretToolRun = (args, input) => {
    calls.push({ args: [...args], ...(input !== undefined && { input }) });
    const accountAt = args.indexOf("account"), serviceAt = args.indexOf("service");
    const account = accountAt >= 0 ? args[accountAt + 1] : undefined;
    if (!account || serviceAt < 0 || args[serviceAt + 1] !== SERVICE) return { status: 1, stdout: "", stderr: "unexpected" };
    if (args[0] === "lookup") {
      if (failLookup) return { status: 1, stdout: "", stderr: "secret-tool: The name org.freedesktop.secrets was not provided" };
      const value = items.get(account);
      // A locked keyring cannot hand out the secret, and secret-tool reports that exactly like a missing item.
      if (locked && value !== undefined) return { status: 1, stdout: "", stderr: "" };
      return value === undefined ? { status: 1, stdout: "", stderr: "" } : { status: 0, stdout: value, stderr: "" };
    }
    if (args[0] === "search") {
      if (!args.includes("--all")) return { status: 1, stdout: "", stderr: "missing --all" };
      if (failSearch) return { status: 1, stdout: "", stderr: "secret-tool: The name org.freedesktop.secrets was not provided" };
      const value = items.get(account);
      if (value === undefined) return { status: 0, stdout: "", stderr: "" };
      // Like secret-tool: a locked item is listed, without its secret, with a message on stderr.
      return {
        status: 0,
        stdout: `[no path]\nlabel = Solum credentials\n${locked ? "" : `secret = ${value}\n`}created = 2026-01-01 00:00:00\n`,
        stderr: locked ? "secret-tool: cannot retrieve the secret of a locked item" : "",
      };
    }
    if (args[0] === "store") {
      if (!args[1]?.startsWith("--label=Solum ")) return { status: 1, stdout: "", stderr: "missing label" };
      if (failStore) return { status: 1, stdout: "", stderr: "secret-tool: failed" };
      // Upstream read_password_stdin reads stdin into an 8192-byte buffer: a full buffer warns and the rest is cut.
      const raw = input ?? "";
      if (!ignoreStore) items.set(account, raw.length >= 8192 ? raw.slice(0, 8192) : raw);
      return { status: 0, stdout: "", stderr: raw.length >= 8192 ? "secret-tool: password is too long" : "" };
    }
    if (args[0] === "clear") {
      if (failClear) return { status: 1, stdout: "", stderr: "secret-tool: busy" };
      // A locked keyring skips the item and still reports success.
      if (locked) return { status: 0, stdout: "", stderr: "" };
      const existed = items.delete(account);
      return existed || !missingClearFails ? { status: 0, stdout: "", stderr: "" } : { status: 1, stdout: "", stderr: "" };
    }
    return { status: 1, stdout: "", stderr: "unexpected" };
  };
  return {
    items, calls, run,
    setFailLookup: (value: boolean) => { failLookup = value; },
    setFailSearch: (value: boolean) => { failSearch = value; },
    setFailStore: (value: boolean) => { failStore = value; },
    setFailClear: (value: boolean) => { failClear = value; },
    setIgnoreStore: (value: boolean) => { ignoreStore = value; },
    setLocked: (value: boolean) => { locked = value; },
    setMissingClearFails: (value: boolean) => { missingClearFails = value; },
  };
}

interface JournalItem { createdAt: number }
const entryDir = (workspace: string, folder = "credentials") => join(workspace, ".solum-keyring", folder);
const entryFile = (workspace: string, account: string, folder = "credentials") => join(entryDir(workspace, folder), `${account}.json`);
/** A finished lock database with the Solum marker, as left beside an index entry by an earlier save. */
const markerLock = (workspace: string, account: string, folder = "credentials") => {
  const path = join(entryDir(workspace, folder), `.lock-${account}`);
  const db = new DatabaseSync(path);
  try {
    db.exec("CREATE TABLE IF NOT EXISTS solum_keyring_lock (id INTEGER PRIMARY KEY CHECK (id = 1), magic TEXT NOT NULL); INSERT OR IGNORE INTO solum_keyring_lock (id, magic) VALUES (1, 'solum-keyring-lock-v1')");
  } finally { db.close(); }
  chmodSync(path, 0o600);
};
const journal = (workspace: string, folder = "credentials") => {
  let names: string[] = [];
  try { names = readdirSync(entryDir(workspace, folder)); } catch { return {} as Record<string, JournalItem>; }
  return Object.fromEntries(names.filter((name) => !name.startsWith(".") && name.endsWith(".json"))
    .map((name) => [name.slice(0, -5), JSON.parse(readFileSync(join(entryDir(workspace, folder), name), "utf8")) as JournalItem])) as Record<string, JournalItem>;
};

let dir: string;
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

describe("Linux Secret Service vault", () => {
  it("round-trips ASCII, non-ASCII, newline and empty values without putting the value in arguments or the index", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keyring-"));
    const workspace = join(dir, "workspace"), fake = fakeSecretTool(), vault = new SecretServiceVault(workspace, "credentials", fake.run);
    const accountOf = (name: string) => keychainAccount(workspace, "credentials", name);
    for (const [name, value] of [["token", "synthetic-ascii-token_123"], ["hangul", "한글 비밀 값"], ["lines", "first\nsecond"], ["emoji", "secret 🔐"], ["empty", ""]] as const) {
      await vault.set(name, value);
      expect(await vault.get(name)).toBe(value);
      expect(readFileSync(entryFile(workspace, accountOf(name)), "utf8")).not.toContain(value || "__never__");
      expect(journal(workspace)[accountOf(name)]?.createdAt).toBeTypeOf("number");
      await vault.delete(name);
      expect(await vault.get(name)).toBeUndefined();
      expect(journal(workspace)).toEqual({});
    }
    const stores = fake.calls.filter(({ args }) => args[0] === "store");
    expect(stores).toHaveLength(5);
    for (const call of stores) {
      expect(call.args.slice(1, 2)).toEqual([expect.stringMatching(/^--label=Solum credentials: (token|hangul|lines|emoji|empty)$/)]);
      expect(call.args.slice(2)).toEqual(["service", SERVICE, "account", expect.stringMatching(/^[a-z0-9]{24}-credentials-(token|hangul|lines|emoji|empty)$/)]);
    }
    const text = JSON.stringify(stores.map((call) => call.args));
    expect(text).not.toContain("synthetic-ascii-token_123");
    expect(text).not.toContain("한글");
    expect(text).not.toContain("first\\nsecond");
    expect(text).not.toContain("secret 🔐");
    // Values that are not printable ASCII travel only on stdin, as base64.
    for (const store of stores.filter(({ input }) => input?.startsWith("v2:"))) expect(store.input).toMatch(/^v2:[A-Za-z0-9+/]+=*$/);
    expect(fake.calls.filter(({ args }) => args[0] === "clear")).toHaveLength(5);
    // One lookup confirms each save, one serves each read, and a quiet-absent lookup (after delete) is checked once.
    expect(fake.calls.filter(({ args }) => args[0] === "lookup")).toHaveLength(15);
    // A search is made only for one exact service and account (locked-or-not check): never to list a keyring.
    const searches = fake.calls.filter(({ args }) => args[0] === "search");
    expect(searches).toHaveLength(10);
    for (const { args } of searches) expect(args).toEqual(["search", "--all", "service", SERVICE, "account", expect.stringMatching(/^[a-z0-9]{24}-credentials-/)]);
    expect(fake.calls.some(({ args }) => args[0] === "dump")).toBe(false);
  });

  it("keeps workspaces and folders apart, validates names, and refuses oversized values first", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keyring-"));
    const fake = fakeSecretTool(), first = join(dir, "first"), second = join(dir, "second");
    const a = new SecretServiceVault(first, "credentials", fake.run), b = new SecretServiceVault(first, "credentials-mcp", fake.run), c = new SecretServiceVault(second, "credentials", fake.run);
    await a.set("token", "first-workspace");
    await b.set("token", "other-folder");
    await c.set("token", "second-workspace");
    expect(await a.get("token")).toBe("first-workspace");
    expect(await b.get("token")).toBe("other-folder");
    expect(await c.get("token")).toBe("second-workspace");
    expect(fake.items.size).toBe(3);
    expect(Object.keys(journal(first, "credentials"))).toEqual([keychainAccount(first, "credentials", "token")]);
    expect(Object.keys(journal(first, "credentials-mcp"))).toEqual([keychainAccount(first, "credentials-mcp", "token")]);
    expect(keychainAccount(first, "credentials-mcp", "token")).toMatch(/^[a-f0-9]{24}-credentials-mcp-token$/);

    const before = fake.calls.length;
    await expect(() => a.set("bad name", "value")).rejects.toThrow(/Not a name for a password/);
    await expect(() => a.set("big", "x".repeat(256 * 1024 + 1))).rejects.toThrow(/too long/);
    expect(fake.calls).toHaveLength(before);
  });

  it("refuses a value that secret-tool would cut short before changing the stored value, its index, or the keyring", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keyring-"));
    const workspace = join(dir, "workspace"), fake = fakeSecretTool(), vault = new SecretServiceVault(workspace, "credentials", fake.run);
    const account = (name: string) => keychainAccount(workspace, "credentials", name);
    const createdAt = (name: string) => journal(workspace)[account(name)]?.createdAt;
    await vault.set("token", "short-old-value");
    const tokenAt = createdAt("token");
    expect(tokenAt).toBeTypeOf("number");

    // Printable ASCII is stored as v1:<value>; 8188 bytes fit under the 8191-byte encoded limit, one more does not.
    const fitsAscii = "a".repeat(8188);
    await vault.set("token", fitsAscii);
    expect(await vault.get("token")).toBe(fitsAscii);
    expect(fake.items.get(account("token"))).toBe("v1:" + fitsAscii);
    expect(createdAt("token")).toBe(tokenAt);
    const calls = fake.calls.length;
    await expect(() => vault.set("token", "a".repeat(8189))).rejects.toThrow(/too long to store in the system keyring/);
    expect(fake.calls.length).toBe(calls);

    // Non-ASCII is base64 encoded (v2:), so 6141 bytes fit and 6144 do not.
    const fitsWide = "\ud55c".repeat(2047);
    await vault.set("wide", fitsWide);
    expect(await vault.get("wide")).toBe(fitsWide);
    expect(fake.items.get(account("wide"))).toMatch(/^v2:/);
    const wideCalls = fake.calls.length;
    await expect(() => vault.set("wide", "\ud55c".repeat(2048))).rejects.toThrow(/too long to store in the system keyring/);
    expect(fake.calls.length).toBe(wideCalls);

    // A same-name replacement over the limit leaves the old value, its index entry and the keyring untouched.
    const itemsBefore = new Map(fake.items), journalBefore = journal(workspace), beforeCalls = fake.calls.length;
    await expect(() => vault.set("token", "b".repeat(16 * 1024))).rejects.toThrow(/too long to store in the system keyring/);
    expect(fake.calls.length).toBe(beforeCalls);
    expect(fake.items).toEqual(itemsBefore);
    expect(journal(workspace)).toEqual(journalBefore);
    expect(await vault.get("token")).toBe(fitsAscii);
  });

  it("fails closed on keyring errors, foreign or malformed items, a damaged index entry, and a save that does not read back", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keyring-"));
    const workspace = join(dir, "workspace"), fake = fakeSecretTool(), vault = new SecretServiceVault(workspace, "credentials", fake.run);
    const account = (name: string) => keychainAccount(workspace, "credentials", name);

    fake.setFailLookup(true);
    await expect(() => vault.get("token")).rejects.toThrow(/cannot be read from the system keyring/);
    fake.setFailLookup(false);

    for (const raw of ["something-else", "v2:???", "v2:YR==", "v2:YQ", "v1:bad\u0001", "v1:bad\n"]) {
      fake.items.set(account("foreign"), raw);
      await expect(() => vault.get("foreign")).rejects.toThrow(/not one that Solum saved/);
    }
    fake.items.clear();

    fake.setFailStore(true);
    await expect(() => vault.set("token", "value")).rejects.toThrow(/could not be saved/);
    fake.setFailStore(false);

    fake.setIgnoreStore(true);
    await expect(() => vault.set("ignored", "value")).rejects.toThrow(/could not be saved/);
    fake.setIgnoreStore(false);

    await vault.set("kept", "kept-value");
    fake.setFailClear(true);
    await expect(() => vault.delete("kept")).rejects.toThrow(/could not be removed/);
    fake.setFailClear(false);

    // A locked keyring answers clear with success but keeps the item, and lookup reports it like an absent item:
    // the search still lists it, so delete fails closed and keeps the journal, and get does not say "missing".
    const keptAccount = account("kept");
    expect(journal(workspace)[keptAccount]).toBeDefined();
    fake.setLocked(true);
    await expect(() => vault.delete("kept")).rejects.toThrow(/could not be removed/);
    expect(fake.items.get(keptAccount)).toBe("v1:kept-value");
    expect(journal(workspace)[keptAccount]).toBeDefined();
    await expect(() => vault.get("kept")).rejects.toThrow(/cannot be read/);
    // A failed search is "unknown" too: neither get nor delete guesses.
    fake.setLocked(false);
    fake.setFailSearch(true);
    await expect(() => vault.get("never-there")).rejects.toThrow(/cannot be read/);
    fake.setFailSearch(false);
    expect(await vault.get("kept")).toBe("kept-value");
    // Clearing an item that is already gone is fine whether clear reports it or not.
    fake.setMissingClearFails(true);
    await vault.delete("never-there");
    fake.items.delete(account("kept"));
    await vault.delete("kept");
    fake.setMissingClearFails(false);

    // A damaged entry fails closed for that item and is left untouched by tidy; other names are not blocked.
    const corruptAccount = account("orphan");
    mkdirSync(entryDir(workspace), { recursive: true, mode: 0o700 });
    markerLock(workspace, corruptAccount);
    writeFileSync(entryFile(workspace, corruptAccount), "{not json", "utf8");
    fake.items.set(corruptAccount, "v1:old");
    await expect(() => vault.set("orphan", "value")).rejects.toThrow(/index cannot be read/);
    await expect(() => vault.get("orphan")).rejects.toThrow(/index cannot be read/);
    await vault.tidy([], new Date(Date.now() + 60_000));
    expect(fake.items.get(corruptAccount)).toBe("v1:old");
    expect(readFileSync(entryFile(workspace, corruptAccount), "utf8")).toBe("{not json");
    await vault.set("new", "value");
    expect(await vault.get("new")).toBe("value");
  });

  it("takes away only old, unused items this vault wrote, never other keyring items", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keyring-"));
    const workspace = join(dir, "workspace");
    let clock = Date.parse("2026-12-29T00:00:00Z");
    const fake = fakeSecretTool(), vault = new SecretServiceVault(workspace, "credentials", fake.run, () => clock);
    const account = (name: string) => keychainAccount(workspace, "credentials", name);
    await vault.set("orphan", "left by a crash");
    await vault.set("live", "still used");
    clock += 2 * 60 * 60 * 1000;
    await vault.set("new-orphan", "just saved");
    const otherWorkspace = keychainAccount(join(dir, "other"), "credentials", "orphan");
    fake.items.set(otherWorkspace, "v1:other-workspace");
    fake.items.set("other-app", "v1:not-solum");
    await vault.tidy(["live"], new Date(clock - 60 * 60 * 1000));
    expect(fake.items.has(account("orphan"))).toBe(false);
    expect(fake.items.has(account("live"))).toBe(true);
    expect(fake.items.has(account("new-orphan"))).toBe(true);
    expect(fake.items.has(otherWorkspace)).toBe(true);
    expect(fake.items.has("other-app")).toBe(true);
    expect(Object.keys(journal(workspace)).sort()).toEqual([account("live"), account("new-orphan")].sort());
    expect(fake.calls.some(({ args }) => args[0] === "dump")).toBe(false);
    // Searches only name the exact service and account of an item it clears, never the whole keyring.
    for (const { args } of fake.calls.filter(({ args }) => args[0] === "search")) expect(args).toEqual(["search", "--all", "service", SERVICE, "account", expect.stringMatching(/^[a-z0-9]{24}-credentials-/)]);
  });

  it("treats an unrecognized or noisy search answer as unknown, never as absent", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keyring-"));
    const workspace = join(dir, "workspace"), fake = fakeSecretTool();
    await new SecretServiceVault(workspace, "credentials", fake.run).set("kept", "value");
    const account = keychainAccount(workspace, "credentials", "kept");
    const odd = [
      { status: 0, stdout: "something unexpected\n", stderr: "" },
      { status: 0, stdout: "/org/foo\nlabel = x\n", stderr: "" },
      { status: 0, stdout: "[no path]\nlabel = Solum\n", stderr: "secret-tool: cannot retrieve the secret\n" },
      { status: 0, stdout: "", stderr: "secret-tool: diagnostic message\n" },
    ];
    for (const search of odd) {
      const run: SecretToolRun = (args, input) => args[0] === "lookup" ? { status: 1, stdout: "", stderr: "" }
        : args[0] === "search" ? search
        : args[0] === "clear" ? { status: 1, stdout: "", stderr: "" } : fake.run(args, input);
      const vault = new SecretServiceVault(workspace, "credentials", run);
      await expect(() => vault.get("kept")).rejects.toThrow(/cannot be read/);
      await expect(() => vault.delete("kept")).rejects.toThrow(/could not be removed/);
      expect(fake.items.get(account)).toBe("v1:value");
      expect(journal(workspace)[account]).toBeDefined();
    }
  });

  it.skipIf(process.platform === "win32")("default runner keeps stderr on exit 0 from a real fake executable, so a diagnostic is unknown and the journal stays", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keyring-"));
    const workspace = join(dir, "workspace"), bin = join(dir, "bin");
    mkdirSync(bin);
    const tool = join(bin, "secret-tool");
    const account = keychainAccount(workspace, "credentials", "kept");
    // The index entry says this workspace used the keyring and holds an item, as after an earlier save.
    mkdirSync(entryDir(workspace), { recursive: true, mode: 0o700 });
    markerLock(workspace, account);
    writeFileSync(entryFile(workspace, account), JSON.stringify({ createdAt: Date.now() }) + "\n", "utf8");
    const originalPath = process.env.PATH;
    // The default runner (no injected function) finds secret-tool on process.env.PATH; the temp PATH holds only the
    // fake executable, so no real keyring or installed secret-tool can be reached.
    process.env.PATH = bin;
    try {
      // Clear reports success quietly and lookup is a quiet exit 1 (missing/locked), while search exits 0 with empty
      // stdout and a diagnostic on stderr. That answer is unknown: delete must fail and keep the journal, and get must
      // not report the item as absent.
      writeFileSync(tool, "#!/bin/sh\ncase \"$1\" in\n  lookup) exit 1;;\n  clear) exit 0;;\n  search) echo 'secret-tool: diagnostic from a fake tool' >&2; exit 0;;\n  *) echo 'unexpected' >&2; exit 1;;\nesac\n");
      chmodSync(tool, 0o755);
      const vault = new SecretServiceVault(workspace, "credentials");
      await expect(() => vault.get("kept")).rejects.toThrow(/cannot be read from the system keyring/);
      await expect(() => vault.delete("kept")).rejects.toThrow(/could not be removed from the system keyring/);
      expect(journal(workspace)[account]).toBeDefined();

      // A tool that exits 0 with empty stdout and a diagnostic on stderr for every command is never taken as a quiet
      // empty answer either.
      writeFileSync(tool, "#!/bin/sh\necho 'secret-tool: diagnostic from a fake tool' >&2\nexit 0\n");
      chmodSync(tool, 0o755);
      const noisy = new SecretServiceVault(workspace, "credentials");
      await expect(() => noisy.get("kept")).rejects.toThrow(/cannot be read from the system keyring/);
      await expect(() => noisy.delete("kept")).rejects.toThrow(/could not be removed from the system keyring/);
      await expect(() => noisy.set("new", "value")).rejects.toThrow(/could not be saved in the system keyring/);
      expect(journal(workspace)[account]).toBeDefined();
    } finally {
      if (originalPath === undefined) delete process.env.PATH;
      else process.env.PATH = originalPath;
    }
  });

  it("keeps a same-name save that lands while a delete is confirming the item is gone", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keyring-"));
    const workspace = join(dir, "workspace"), fake = fakeSecretTool();
    const account = keychainAccount(workspace, "credentials", "kept");
    await new SecretServiceVault(workspace, "credentials", fake.run).set("kept", "old");
    let saved = false;
    const run: SecretToolRun = async (args, input) => {
      // Clear already succeeded; while the confirming search reports the item absent, another context saves the same
      // name again (journal written, then the new value stored).
      if (args[0] === "search" && !saved) {
        saved = true;
        await new SecretServiceVault(workspace, "credentials", fake.run).set("kept", "new");
        return { status: 0, stdout: "", stderr: "" };
      }
      return fake.run(args, input);
    };
    await new SecretServiceVault(workspace, "credentials", run).delete("kept");
    expect(saved).toBe(true);
    // The new item keeps its journal entry, so a later tidy can find and clean it.
    expect(fake.items.get(account)).toBe("v1:new");
    expect(journal(workspace)[account]?.createdAt).toBeTypeOf("number");
    // And the next tidy sees it: it is fresh only while its recorded time is recent; unused old items are found.
    await new SecretServiceVault(workspace, "credentials", fake.run).tidy([], new Date(Date.now() + 60_000));
    expect(fake.items.has(account)).toBe(false);
    expect(journal(workspace)).toEqual({});
  });

  it("keeps a same-name save that lands while tidy is removing an old item", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keyring-"));
    const workspace = join(dir, "workspace"), fake = fakeSecretTool();
    const account = keychainAccount(workspace, "credentials", "orphan");
    let clock = Date.now() - 2 * 60 * 60 * 1000;
    await new SecretServiceVault(workspace, "credentials", fake.run, () => clock).set("orphan", "old");
    clock = Date.now();
    let saved = false;
    const run: SecretToolRun = async (args, input) => {
      if (args[0] === "search" && !saved) {
        saved = true;
        await new SecretServiceVault(workspace, "credentials", fake.run, () => clock).set("orphan", "new");
        return { status: 0, stdout: "", stderr: "" };
      }
      return fake.run(args, input);
    };
    await new SecretServiceVault(workspace, "credentials", run, () => clock).tidy([], new Date(clock - 60 * 60 * 1000));
    expect(saved).toBe(true);
    expect(fake.items.get(account)).toBe("v1:new");
    expect(journal(workspace)[account]?.createdAt).toBeTypeOf("number");
  });

  it("waits for a same-account lock held by another live process, fails closed on timeout, and never removes it", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keyring-"));
    const workspace = join(dir, "workspace"), fake = fakeSecretTool();
    const account = keychainAccount(workspace, "credentials", "kept");
    mkdirSync(entryDir(workspace), { recursive: true });
    const lockPath = join(entryDir(workspace), `.lock-${account}`);
    const ready = join(dir, "lock-ready");
    const vaultUrl = pathToFileURL(resolve(import.meta.dirname, "../../dist/security/secretService.js")).href;
    const holderScript = (holdMs: number) => `
      import { writeFileSync } from "node:fs";
      const { SecretServiceVault } = await import(${JSON.stringify(vaultUrl)});
      const items = new Map();
      const cell = new Int32Array(new SharedArrayBuffer(4));
      let signaled = false;
      const run = (args, input) => {
        const account = args[args.indexOf("account") + 1];
        if (args[0] === "store") {
          if (!signaled) { signaled = true; writeFileSync(${JSON.stringify(ready)}, "1"); Atomics.wait(cell, 0, 0, ${holdMs}); }
          items.set(account, input); return { status: 0, stdout: "", stderr: "" };
        }
        if (args[0] === "lookup") return items.has(account) ? { status: 0, stdout: items.get(account), stderr: "" } : { status: 1, stdout: "", stderr: "" };
        if (args[0] === "search") return { status: 0, stdout: "", stderr: "" };
        if (args[0] === "clear") { items.delete(account); return { status: 0, stdout: "", stderr: "" }; }
        return { status: 1, stdout: "", stderr: "unexpected" };
      };
      new SecretServiceVault(${JSON.stringify(workspace)}, "credentials", run).set("kept", "child");
      setInterval(() => {}, 1000);
    `;
    const startHolder = async (holdMs: number) => {
      rmSync(ready, { force: true });
      const child = spawn(process.execPath, ["--input-type=module", "-e", holderScript(holdMs)], { stdio: "ignore" });
      for (let i = 0; i < 500 && !existsSync(ready); i++) await new Promise((done) => setTimeout(done, 10));
      expect(existsSync(ready)).toBe(true);
      return child;
    };

    // A live holder for 500 ms: the save waits for it and then goes on; the holder's lock file is left alone.
    const short = await startHolder(500);
    try {
      const vault = new SecretServiceVault(workspace, "credentials", fake.run);
      const started = Date.now();
      await vault.set("kept", "value");
      expect(Date.now() - started).toBeGreaterThanOrEqual(250);
      expect(existsSync(lockPath)).toBe(true);
      expect(await vault.get("kept")).toBe("value");
      expect(journal(workspace)[account]?.createdAt).toBeTypeOf("number");
    } finally {
      short.kill();
    }

    // A live holder past the wait limit: the save fails closed, changes nothing and leaves the lock where it is.
    const long = await startHolder(6_500);
    try {
      const vault = new SecretServiceVault(workspace, "credentials", fake.run);
      const beforeCalls = fake.calls.length, beforeJournal = JSON.stringify(journal(workspace));
      const beforeLock = statSync(lockPath);
      const started = Date.now();
      await expect(() => vault.set("kept", "blocked-value")).rejects.toThrow(/busy with another Solum process/);
      expect(Date.now() - started).toBeGreaterThanOrEqual(4_000);
      // The live owner's lock file and the journal are left exactly as they were, and no keyring call ran.
      const afterLock = statSync(lockPath);
      expect(afterLock.dev).toBe(beforeLock.dev);
      expect(afterLock.ino).toBe(beforeLock.ino);
      expect(fake.calls).toHaveLength(beforeCalls);
      expect(JSON.stringify(journal(workspace))).toBe(beforeJournal);
    } finally {
      long.kill();
    }
  }, 20_000);

  it("opens a lock file left by a process that ended without blocking", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keyring-"));
    const workspace = join(dir, "workspace"), fake = fakeSecretTool();
    await new SecretServiceVault(workspace, "credentials", fake.run).set("kept", "old");
    // The lock file stays beside the index with no open transaction; the operating system dropped the lock on close.
    const lockPath = join(entryDir(workspace), `.lock-${keychainAccount(workspace, "credentials", "kept")}`);
    expect(existsSync(lockPath)).toBe(true);
    const start = Date.now();
    const second = new SecretServiceVault(workspace, "credentials", fake.run);
    await second.set("kept", "value");
    expect(Date.now() - start).toBeLessThan(2_000);
    expect(await second.get("kept")).toBe("value");
  });

  it("refuses a symlink or unrelated database at the lock path without touching the target", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keyring-"));
    const workspace = join(dir, "workspace"), fake = fakeSecretTool();
    const account = keychainAccount(workspace, "credentials", "kept");
    mkdirSync(entryDir(workspace), { recursive: true, mode: 0o700 });
    // An unrelated owned, private SQLite database with its own table.
    const makeDummy = (path: string) => {
      rmSync(path, { force: true });
      const db = new DatabaseSync(path);
      try {
        db.exec("CREATE TABLE other_app (note TEXT NOT NULL); INSERT INTO other_app (note) VALUES ('keep me')");
      } finally { db.close(); }
      chmodSync(path, 0o600);
    };
    const dummy = join(dir, "dummy.sqlite"), lockPath = join(entryDir(workspace), `.lock-${account}`);
    makeDummy(dummy);
    const bytes = readFileSync(dummy), mode = statSync(dummy).mode & 0o777;
    symlinkSync(dummy, lockPath);
    const vault = new SecretServiceVault(workspace, "credentials", fake.run);
    await expect(() => vault.set("kept", "value")).rejects.toThrow(/index lock is not safe/);
    // The target is left exactly as it was (not chmodded, no table added, unchanged bytes) and no keyring call was made.
    expect(statSync(dummy).mode & 0o777).toBe(mode);
    expect(readFileSync(dummy)).toEqual(bytes);

    // A regular unrelated database at the lock path is refused without any CREATE/INSERT into it.
    rmSync(lockPath, { force: true });
    makeDummy(lockPath);
    const lockBytes = readFileSync(lockPath);
    await expect(() => vault.set("kept", "value")).rejects.toThrow(/index lock is not safe/);
    expect(readFileSync(lockPath)).toEqual(lockBytes);
    expect(fake.calls).toHaveLength(0);
  });

  it("fails closed when the index folder or its parent is not private", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keyring-"));
    const workspace = join(dir, "workspace"), fake = fakeSecretTool();
    mkdirSync(entryDir(workspace), { recursive: true, mode: 0o700 });
    chmodSync(entryDir(workspace), 0o777);
    const vault = new SecretServiceVault(workspace, "credentials", fake.run);
    await expect(() => vault.set("kept", "value")).rejects.toThrow(/index cannot be read/);
    await expect(() => vault.get("kept")).rejects.toThrow(/index cannot be read/);
    expect(fake.calls).toHaveLength(0);

    // A symlink in place of the index directory is refused too.
    const workspace2 = join(dir, "workspace2"), elsewhere = join(dir, "elsewhere");
    mkdirSync(elsewhere, { recursive: true, mode: 0o700 });
    mkdirSync(workspace2, { recursive: true, mode: 0o700 });
    symlinkSync(elsewhere, join(workspace2, ".solum-keyring"));
    const second = new SecretServiceVault(workspace2, "credentials", fake.run);
    await expect(() => second.set("kept", "value")).rejects.toThrow(/index cannot be read/);
    expect(fake.calls).toHaveLength(0);
  });

  it("fails closed when the live lock pathname is moved away while its journal exists", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keyring-"));
    const workspace = join(dir, "workspace"), fake = fakeSecretTool();
    const account = keychainAccount(workspace, "credentials", "kept");
    await new SecretServiceVault(workspace, "credentials", fake.run).set("kept", "old");
    const lockPath = join(entryDir(workspace), `.lock-${account}`);
    renameSync(lockPath, join(entryDir(workspace), "moved-lock"));
    const before = fake.calls.length;
    const second = new SecretServiceVault(workspace, "credentials", fake.run);
    // A new lock file at the vacated name is never created over a journal that is still there.
    await expect(() => second.set("kept", "new")).rejects.toThrow(/index lock is not safe/);
    await expect(() => second.delete("kept")).rejects.toThrow(/index lock is not safe/);
    expect(fake.calls).toHaveLength(before);
    expect(fake.items.get(account)).toBe("v1:old");
    expect(journal(workspace)[account]?.createdAt).toBeTypeOf("number");
  });

  it("fails closed when the held lock pathname is moved while a save is running", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keyring-"));
    const workspace = join(dir, "workspace"), fake = fakeSecretTool();
    const account = keychainAccount(workspace, "credentials", "kept");
    await new SecretServiceVault(workspace, "credentials", fake.run).set("kept", "old");
    const lockPath = join(entryDir(workspace), `.lock-${account}`);
    let moved = false;
    const run: SecretToolRun = (args, input) => {
      if (args[0] === "store" && !moved) {
        moved = true;
        renameSync(lockPath, lockPath + ".moved");
      }
      return fake.run(args, input);
    };
    await expect(() => new SecretServiceVault(workspace, "credentials", run).set("kept", "new")).rejects.toThrow(/index lock is not safe/);
    expect(moved).toBe(true);
    // The journal written before the store stays, so tidy can still find the item.
    expect(journal(workspace)[account]?.createdAt).toBeTypeOf("number");
  });

  it("shares the outer lock through a symlinked workspace alias instead of taking a second transaction", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keyring-"));
    const workspace = join(dir, "workspace"), alias = join(dir, "alias"), fake = fakeSecretTool();
    mkdirSync(workspace, { recursive: true, mode: 0o700 });
    symlinkSync(workspace, alias);
    await new SecretServiceVault(workspace, "credentials", fake.run).set("kept", "old");
    const account = keychainAccount(workspace, "credentials", "kept");
    let saved = false;
    const run: SecretToolRun = async (args, input) => {
      if (args[0] === "search" && !saved) {
        saved = true;
        // Same physical workspace through a symlink: this must share the outer lock, not wait/refuse on a second
        // connection (and it must not drop the outer lock in this process).
        await new SecretServiceVault(alias, "credentials", fake.run).set("kept", "new");
        return { status: 0, stdout: "", stderr: "" };
      }
      return fake.run(args, input);
    };
    const started = Date.now();
    await new SecretServiceVault(workspace, "credentials", run).delete("kept");
    expect(saved).toBe(true);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(fake.items.get(account)).toBe("v1:new");
    expect(journal(workspace)[account]?.createdAt).toBeTypeOf("number");
  });

  it("fails closed when the index folder is replaced and the lock inode moved while a save is running", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keyring-"));
    const workspace = join(dir, "workspace"), fake = fakeSecretTool();
    const account = keychainAccount(workspace, "credentials", "kept");
    await new SecretServiceVault(workspace, "credentials", fake.run).set("kept", "old");
    const folder = entryDir(workspace), moved = folder + ".moved";
    let swapped = false;
    const run: SecretToolRun = (args, input) => {
      if (args[0] === "store" && !swapped) {
        swapped = true;
        // The folder is replaced and the very same lock inode moved into the new folder, without the journal.
        renameSync(folder, moved);
        mkdirSync(folder, { mode: 0o700 });
        renameSync(join(moved, `.lock-${account}`), join(folder, `.lock-${account}`));
      }
      return fake.run(args, input);
    };
    await expect(() => new SecretServiceVault(workspace, "credentials", run).set("kept", "new")).rejects.toThrow(/index lock is not safe/);
    expect(swapped).toBe(true);
    // The journal written before the store is preserved in the folder that was moved aside.
    expect(JSON.parse(readFileSync(join(moved, `${account}.json`), "utf8")).generation).toBeTypeOf("string");
  });

  it("keeps an item in the index when removal fails and tries again next time", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keyring-"));
    const workspace = join(dir, "workspace"), fake = fakeSecretTool(), vault = new SecretServiceVault(workspace, "credentials", fake.run);
    await vault.set("orphan", "left");
    const account = keychainAccount(workspace, "credentials", "orphan");
    fake.setFailClear(true);
    await vault.tidy([], new Date(Date.now() + 60_000));
    expect(fake.items.has(account)).toBe(true);
    expect(journal(workspace)[account]?.createdAt).toBeTypeOf("number");
    fake.setFailClear(false);
    fake.setLocked(true);
    // It says so, so that nobody goes on asking a keyring that is locked.
    await expect(vault.tidy([], new Date(Date.now() + 60_000))).rejects.toThrow(StoreRefused);
    expect(fake.items.has(account)).toBe(true);
    expect(journal(workspace)[account]).toBeDefined();
    fake.setLocked(false);
    await vault.tidy([], new Date(Date.now() + 60_000));
    expect(fake.items.has(account)).toBe(false);
    expect(journal(workspace)).toEqual({});
  });

  it("keeps both entries when two contexts interleave, and a write during tidy", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keyring-"));
    const workspace = join(dir, "workspace"), fake = fakeSecretTool();
    const account = (name: string) => keychainAccount(workspace, "credentials", name);
    let interleaved = false;
    const run: SecretToolRun = async (args, input) => {
      if (args[0] === "store" && !interleaved) {
        interleaved = true;
        // Another process writes its own item while this one is storing.
        await new SecretServiceVault(workspace, "credentials", fake.run).set("b", "from B");
      }
      return fake.run(args, input);
    };
    await new SecretServiceVault(workspace, "credentials", run).set("a", "from A");
    expect(journal(workspace)[account("a")]).toBeDefined();
    expect(journal(workspace)[account("b")]).toBeDefined();
    expect(fake.items.get(account("a"))).toBe("v1:from A");
    expect(fake.items.get(account("b"))).toBe("v1:from B");
    expect(await new SecretServiceVault(workspace, "credentials", fake.run).get("b")).toBe("from B");

    await new SecretServiceVault(workspace, "credentials", fake.run, () => Date.now() - 2 * 60 * 60 * 1000).set("old-orphan", "old");
    let wroteDuringTidy = false;
    const tidyRun: SecretToolRun = async (args, input) => {
      if (args[0] === "clear" && !wroteDuringTidy) {
        wroteDuringTidy = true;
        await new SecretServiceVault(workspace, "credentials", fake.run).set("written-during-tidy", "fresh");
      }
      return fake.run(args, input);
    };
    await new SecretServiceVault(workspace, "credentials", tidyRun).tidy([], new Date(Date.now() - 60 * 60 * 1000));
    expect(fake.items.has(account("old-orphan"))).toBe(false);
    expect(journal(workspace)[account("old-orphan")]).toBeUndefined();
    expect(journal(workspace)[account("written-during-tidy")]).toBeDefined();
    expect(fake.items.get(account("written-during-tidy"))).toBe("v1:fresh");
  });
});

describe("Credentials with the Secret Service", () => {
  it("stores in the keyring, cleans up old unused items through removeUnused, and leaves no password file in the workspace", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keyring-"));
    const workspace = join(dir, "workspace"), fake = fakeSecretTool();
    const vault = new SecretServiceVault(workspace, "credentials", fake.run), credentials = new Credentials(workspace, "credentials", vault);
    await credentials.add("messenger-token", "synthetic-secret-value");
    expect(await credentials.get("messenger-token")).toBe("synthetic-secret-value");
    expect(existsSync(join(workspace, "credentials"))).toBe(false);
    expect(fake.items.size).toBe(1);
    expect(readFileSync(entryFile(workspace, keychainAccount(workspace, "credentials", "messenger-token")), "utf8")).not.toContain("synthetic-secret-value");
    await credentials.removeUnused([]);
    expect(fake.items.size).toBe(1); // new, kept until older than the grace time
    await vault.tidy([], new Date(Date.now() + 2 * 60 * 60 * 1000));
    expect(fake.items.size).toBe(0);
    const oldVault = new SecretServiceVault(workspace, "credentials", fake.run, () => Date.now() - 2 * 60 * 60 * 1000);
    await new Credentials(workspace, "credentials", oldVault).add("orphan", "left by a crash");
    expect(fake.items.size).toBe(1);
    await credentials.removeUnused([]);
    expect(fake.items.size).toBe(0);
    await credentials.add("messenger-token", "synthetic-secret-value");
    await credentials.delete("messenger-token");
    expect(await credentials.get("messenger-token")).toBeUndefined();
    expect(fake.items.size).toBe(0);
  });

  it("moves a password saved as a file into the keyring on first read, and keeps the file when the save fails", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keyring-"));
    const workspace = join(dir, "workspace"), fake = fakeSecretTool(), file = join(workspace, "credentials", "old-token");
    mkdirSync(join(workspace, "credentials"), { recursive: true, mode: 0o700 });
    writeFileSync(file, "legacy-secret", { mode: 0o600 });
    const credentials = new Credentials(workspace, "credentials", new SecretServiceVault(workspace, "credentials", fake.run));
    expect(await credentials.get("old-token")).toBe("legacy-secret");
    expect(existsSync(file)).toBe(false);
    expect(await credentials.get("old-token")).toBe("legacy-secret");
    expect([...fake.items.values()]).toEqual(["v1:legacy-secret"]);
    expect(journal(workspace)[keychainAccount(workspace, "credentials", "old-token")]?.createdAt).toBeTypeOf("number");

    const other = join(workspace, "credentials-mcp");
    mkdirSync(other, { recursive: true, mode: 0o700 });
    writeFileSync(join(other, "other-token"), "kept-until-saved", { mode: 0o600 });
    fake.setFailStore(true);
    const second = new Credentials(workspace, "credentials-mcp", new SecretServiceVault(workspace, "credentials-mcp", fake.run));
    await expect(() => second.get("other-token")).rejects.toThrow(/could not be saved/);
    expect(readFileSync(join(other, "other-token"), "utf8")).toBe("kept-until-saved");
  });
});

it("fails closed when the keyring base was moved aside and its name is now a dangling link or invalid entry", async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-keyring-"));
  const workspace = join(dir, "workspace");
  mkdirSync(join(workspace, ".solum-keyring", "credentials"), { recursive: true, mode: 0o700 });
  // The previously used base is moved aside; its name becomes a dangling symlink (or a broken mount placeholder).
  renameSync(join(workspace, ".solum-keyring"), join(dir, "moved-base"));
  symlinkSync(join(dir, "nowhere"), join(workspace, ".solum-keyring"));
  // The base is checked first, so the missing child beneath it cannot read as "never used the keyring".
  expect(hasKeyringIndex(workspace, "credentials")).toBe(true);
  const env = { PATH: join(dir, "empty-bin") };
  const vault = await systemVault(workspace, "credentials", "linux", env);
  expect(vault).toBeInstanceOf(SecretServiceVault);
  const credentials = new Credentials(workspace, "credentials", vault);
  await expect(() => credentials.add("token", "new-plaintext")).rejects.toThrow(/index cannot be read/);
  await expect(() => credentials.get("token")).rejects.toThrow(/index cannot be read/);
  expect(existsSync(join(workspace, "credentials", "token"))).toBe(false);

  // A regular file (or any non-directory) at the base name is uncertain too, while a created symlink is never followed.
  rmSync(join(workspace, ".solum-keyring"), { force: true });
  writeFileSync(join(workspace, ".solum-keyring"), "not a directory", "utf8");
  expect(hasKeyringIndex(workspace, "credentials")).toBe(true);
  expect(await systemVault(workspace, "credentials", "linux", env)).toBeInstanceOf(SecretServiceVault);

  // A valid private base with a genuinely new folder still reads as never used, so that folder may keep plain files.
  const fresh = join(dir, "fresh");
  mkdirSync(join(fresh, ".solum-keyring"), { recursive: true, mode: 0o700 });
  expect(hasKeyringIndex(fresh, "credentials")).toBe(false);
  expect(await systemVault(fresh, "credentials", "linux", env)).toBeUndefined();
});

it("treats any file at the keyring index path as a used index, so a non-directory marker still prevents fallback", async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-keyring-"));
  const workspace = join(dir, "workspace");
  mkdirSync(join(workspace, ".solum-keyring"), { recursive: true });
  // A regular file where the folder's index directory would be is not "never used the keyring".
  writeFileSync(join(workspace, ".solum-keyring", "credentials"), "marker", "utf8");
  expect(hasKeyringIndex(workspace, "credentials")).toBe(true);
  expect(hasKeyringIndex(workspace, "other")).toBe(false);
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const path = join(bin, "secret-tool");
  writeFileSync(path, "#!/bin/sh\necho 'secret-tool: The name org.freedesktop.secrets was not provided' >&2; exit 1\n");
  chmodSync(path, 0o755);
  expect(await systemVault(workspace, "credentials", "linux", { PATH: bin, DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" })).toBeInstanceOf(SecretServiceVault);
});

describe("choosing the Secret Service on Linux", () => {
  const script = (dir: string, body: string) => {
    const path = join(dir, "secret-tool");
    writeFileSync(path, "#!/bin/sh\n" + body + "\n");
    chmodSync(path, 0o755);
    return path;
  };

  it.skipIf(process.platform === "win32")("needs a session bus, secret-tool on PATH and an answer from the service", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keyring-"));
    const bin = join(dir, "bin"), runtime = join(dir, "run");
    mkdirSync(bin); mkdirSync(runtime);
    const bus = { DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" };
    const create = (body: string) => { rmSync(join(bin, "secret-tool"), { force: true }); script(bin, body); };
    const env = { ...bus, PATH: bin };

    // No session bus at all: headless.
    expect(await secretServiceAvailable({ PATH: bin })).toBe(false);
    // No secret-tool on PATH.
    expect(await secretServiceAvailable(bus)).toBe(false);
    // The tool exists, the bus exists, and the lookup of a missing item is quiet: the service is there.
    create("exit 1");
    expect(await secretServiceAvailable(env)).toBe(true);
    const runtimeEnv = { PATH: bin, XDG_RUNTIME_DIR: runtime };
    expect(await secretServiceAvailable(runtimeEnv)).toBe(false);
    writeFileSync(join(runtime, "bus"), "");
    expect(await secretServiceAvailable(runtimeEnv)).toBe(true);
    // A message on stderr means the service is missing (or locked, or no bus could be reached).
    create("echo 'secret-tool: the secret service is not available' >&2; exit 1");
    expect(await secretServiceAvailable(env)).toBe(false);
    // A busy session that spawns nothing else: an injected runner is used as given.
    create("exit 1");
    expect(await secretServiceAvailable(env, () => ({ status: 1, stdout: "", stderr: "no service" }))).toBe(false);
    expect(await secretServiceAvailable(env, () => ({ status: 1, stdout: "", stderr: "" }))).toBe(true);
  });

  it.skipIf(process.platform === "win32")("returns a SecretServiceVault only on Linux with a reachable service, and keeps files under test or on request", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keyring-"));
    const workspace = join(dir, "workspace"), bin = join(dir, "bin");
    mkdirSync(bin);
    script(bin, "exit 1");
    const env = { PATH: bin, DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" };
    expect(await systemVault(workspace, "credentials", "linux", env)).toBeInstanceOf(SecretServiceVault);
    expect(await systemVault(workspace, "credentials", "linux", { ...env, SOLUM_CREDENTIALS: "file" })).toBeUndefined();
    expect(await systemVault(workspace, "credentials", "linux", { ...env, NODE_ENV: "test" })).toBeUndefined();
    expect(await systemVault(workspace, "credentials", "linux", { ...env, VITEST: "true" })).toBeUndefined();
    expect(await systemVault(workspace, "credentials", "linux", { PATH: bin })).toBeUndefined();
    expect(await systemVault(workspace, "credentials", "win32", env)).toBeUndefined();
    expect(await systemVault(workspace, "credentials", "darwin", { SOLUM_CREDENTIALS: "file" })).toBeUndefined();
    expect(await systemVault(workspace, "credentials", "darwin", {})).toBeInstanceOf(KeychainVault);
  });

  it.skipIf(process.platform === "win32")("stays on the keyring after a restart even when the probe fails, instead of falling back to files", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-keyring-"));
    const workspace = join(dir, "workspace"), bin = join(dir, "bin");
    mkdirSync(bin);
    // First start: the keyring works, and one token is saved there (its index entry exists).
    const fake = fakeSecretTool();
    await new SecretServiceVault(workspace, "credentials", fake.run).set("token", "stored-in-keyring");
    const account = keychainAccount(workspace, "credentials", "token");
    expect(journal(workspace)[account]).toBeDefined();
    // Next start: bus and secret-tool exist, but the service does not answer the probe (locked or not ready yet).
    script(bin, "echo 'secret-tool: The name org.freedesktop.secrets was not provided' >&2; exit 1");
    const env = { PATH: bin, DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" };
    expect(await secretServiceAvailable(env)).toBe(false);
    // The vault is built with an injected runner that fails like the unreachable service, so it can never reach a
    // real keyring through process.env.
    const down: SecretToolRun = () => ({ status: 1, stdout: "", stderr: "secret-tool: The name org.freedesktop.secrets was not provided" });
    const vault = await systemVault(workspace, "credentials", "linux", env, down);
    expect(vault).toBeInstanceOf(SecretServiceVault);
    const credentials = new Credentials(workspace, "credentials", vault);
    // It fails closed: no missing token, no plaintext replacement and no "removed" answer while the keyring item stays.
    for (const change of [() => vault!.get("token"), () => vault!.set("token", "new-plaintext"), () => vault!.delete("token")]) await expect(change).rejects.toThrow(/keyring/);
    await expect(() => credentials.get("token")).rejects.toThrow(PasswordsLocked);
    await expect(() => credentials.add("token", "new-plaintext")).rejects.toThrow(PasswordsLocked);
    expect(existsSync(join(workspace, "credentials", "token"))).toBe(false);
    await expect(() => credentials.delete("token")).rejects.toThrow(PasswordsLocked);
    expect(journal(workspace)[account]).toBeDefined();
    expect(fake.items.get(account)).toBe("v1:stored-in-keyring");
    // The explicit file choice and a folder that never used the keyring still keep files when there is no keyring.
    expect(await systemVault(workspace, "credentials", "linux", { ...env, SOLUM_CREDENTIALS: "file" })).toBeUndefined();
    expect(await systemVault(workspace, "credentials-mcp", "linux", env)).toBeUndefined();
    // A workspace that never used the keyring still starts on files when the probe fails.
    expect(await systemVault(join(dir, "fresh"), "credentials", "linux", env)).toBeUndefined();
  });
});
