import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Credentials, systemVault } from "./credentials.js";
import { keychainAccount } from "./keychain.js";
import { credentialManagerAvailable, CREDENTIAL_TARGET_PREFIX, findPowerShell, hasCredentialManagerIndex, MAX_BLOB, WindowsCredentialVault, type PowerShellRun } from "./windowsCredentialManager.js";

/** A stand-in for the PowerShell program: speaks the same JSON on stdin/stdout and keeps items by target name. */
function fakeCredentialManager() {
  const items = new Map<string, string>(), calls: { args: string[]; request: Record<string, unknown> }[] = [];
  let failSet = false, failGet = false, failDelete = false, ignoreSet = false, stderrOnPing = false, brokenStdout = false;
  const run: PowerShellRun = (args, input) => {
    const request = JSON.parse(input ?? "{}") as Record<string, unknown>;
    calls.push({ args: [...args], request });
    if (brokenStdout) return { status: 0, stdout: "not-json", stderr: "" };
    if (request.op === "ping") {
      if (stderrOnPing) return { status: 0, stdout: JSON.stringify({ ok: true, op: "ping" }), stderr: "warning" };
      return { status: 0, stdout: JSON.stringify({ ok: true, op: "ping" }), stderr: "" };
    }
    if (typeof request.target !== "string" || !request.target.startsWith(CREDENTIAL_TARGET_PREFIX)) return { status: 1, stdout: JSON.stringify({ ok: false, code: 87, message: "bad target" }), stderr: "" };
    const target = request.target;
    if (request.op === "get") {
      if (failGet) return { status: 1, stdout: JSON.stringify({ ok: false, code: 1312, message: "no logon session" }), stderr: "" };
      const value = items.get(target);
      return { status: 0, stdout: JSON.stringify(value === undefined ? { ok: true, found: false } : { ok: true, found: true, data: value }), stderr: "" };
    }
    if (request.op === "set") {
      if (failSet) return { status: 1, stdout: JSON.stringify({ ok: false, code: 5, message: "access denied" }), stderr: "" };
      if (!ignoreSet) items.set(target, String(request.data ?? ""));
      return { status: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
    }
    if (request.op === "delete") {
      if (failDelete) return { status: 1, stdout: JSON.stringify({ ok: false, code: 5, message: "access denied" }), stderr: "" };
      const had = items.delete(target);
      return { status: 0, stdout: JSON.stringify({ ok: true, deleted: had }), stderr: "" };
    }
    return { status: 1, stdout: JSON.stringify({ ok: false, code: 87, message: "unknown" }), stderr: "" };
  };
  return {
    items, calls, run,
    setFailSet: (value: boolean) => { failSet = value; },
    setFailGet: (value: boolean) => { failGet = value; },
    setFailDelete: (value: boolean) => { failDelete = value; },
    setIgnoreSet: (value: boolean) => { ignoreSet = value; },
    setStderrOnPing: (value: boolean) => { stderrOnPing = value; },
    setBrokenStdout: (value: boolean) => { brokenStdout = value; },
  };
}

interface IndexEntry { createdAt: number; generation?: string }
const entryDir = (workspace: string, folder = "credentials") => join(workspace, ".solum-keyring", folder);
const entryFile = (workspace: string, account: string, folder = "credentials") => join(entryDir(workspace, folder), `${account}.json`);
const readEntry = (workspace: string, account: string, folder = "credentials") => JSON.parse(readFileSync(entryFile(workspace, account, folder), "utf8")) as IndexEntry;
const journal = (workspace: string, folder = "credentials") => {
  let names: string[] = [];
  try { names = readdirSync(entryDir(workspace, folder)); } catch { return {} as Record<string, IndexEntry>; }
  return Object.fromEntries(names.filter((name) => !name.startsWith(".") && name.endsWith(".json"))
    .map((name) => [name.slice(0, -5), JSON.parse(readFileSync(join(entryDir(workspace, folder), name), "utf8")) as IndexEntry])) as Record<string, IndexEntry>;
};
const sealedFiles = (workspace: string, folder = "credentials") => {
  try { return readdirSync(entryDir(workspace, folder)).filter((name) => name.endsWith(".sealed")); } catch { return []; }
};
const targetOf = (workspace: string, name: string, folder = "credentials") => CREDENTIAL_TARGET_PREFIX + keychainAccount(workspace, folder, name);

let dir: string;
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

describe("Windows Credential Manager vault", () => {
  it("round-trips ASCII, non-ASCII, newline and empty values without putting the value in arguments or the index", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-credmgr-"));
    const workspace = join(dir, "workspace"), fake = fakeCredentialManager(), vault = new WindowsCredentialVault(workspace, "credentials", fake.run);
    const accountOf = (name: string) => keychainAccount(workspace, "credentials", name);
    for (const [name, value] of [["token", "synthetic-ascii-token_123"], ["hangul", "한글 비밀 값"], ["lines", "first\nsecond"], ["emoji", "secret 🔐"], ["empty", ""]] as const) {
      await vault.set(name, value);
      expect(await vault.get(name)).toBe(value);
      expect(readFileSync(entryFile(workspace, accountOf(name)), "utf8")).not.toContain(value || "__never__");
      expect(readEntry(workspace, accountOf(name))).toMatchObject({ createdAt: expect.any(Number) });
      // The credential blob carries only the encoded value, never the plain text of a non-ASCII one.
      const stored = Buffer.from(fake.items.get(targetOf(workspace, name))!, "base64").toString("utf8");
      expect(stored).toMatch(/^v[12]:/);
      expect(Buffer.from(fake.items.get(targetOf(workspace, name))!, "base64").length).toBeLessThanOrEqual(MAX_BLOB);
      await vault.delete(name);
      expect(await vault.get(name)).toBeUndefined();
      expect(journal(workspace)).toEqual({});
    }
    // The command line is the same fixed script for every request (base64 of UTF-16LE for -EncodedCommand).
    const argsOfCalls = new Set(fake.calls.map(({ args }) => JSON.stringify(args)));
    expect(argsOfCalls.size).toBe(1);
    const args = fake.calls[0]!.args;
    expect(args.slice(0, 6)).toEqual(["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand"]);
    expect(Buffer.from(args[6]!, "base64").toString("utf16le")).toContain("CredReadW");
    expect(args.join(" ")).not.toContain("synthetic-ascii-token_123");
    expect(args.join(" ")).not.toContain("한글");
    // The request on stdin carries base64, not the plain text.
    for (const { request } of fake.calls.filter(({ request }) => request.op === "set")) {
      expect(String(request.data)).not.toContain("synthetic-ascii-token_123");
      expect(String(request.data)).not.toContain("한글");
      expect(String(request.target)).toMatch(/^com\.solum\.credentials\/[a-z0-9]{24}-credentials-/);
    }
    expect(fake.calls.some(({ request }) => request.op === "get" && request.target === "com.solum.credentials/other-app")).toBe(false);
  });

  it("canonicalizes symlinked workspaces, keeps workspaces and folders apart, and refuses oversized values first", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-credmgr-"));
    const real = join(dir, "real-workspace"), alias = join(dir, "alias");
    mkdirSync(real, { recursive: true });
    symlinkSync(real, alias);
    expect(keychainAccount(alias, "credentials", "token")).toBe(keychainAccount(real, "credentials", "token"));
    expect(keychainAccount(real, "credentials", "token")).not.toBe(keychainAccount(join(dir, "other"), "credentials", "token"));
    expect(keychainAccount(real, "credentials", "token")).not.toBe(keychainAccount(real, "credentials-mcp", "token"));
    expect(keychainAccount(real, "credentials-mcp", "token")).toMatch(/^[a-f0-9]{24}-credentials-mcp-token$/);

    const fake = fakeCredentialManager();
    await new Credentials(real, "credentials", new WindowsCredentialVault(real, "credentials", fake.run)).add("token", "via-real");
    expect(await new Credentials(alias, "credentials", new WindowsCredentialVault(alias, "credentials", fake.run)).get("token")).toBe("via-real");
    expect(await new Credentials(real, "credentials", new WindowsCredentialVault(real, "credentials", fake.run)).get("token")).toBe("via-real");
    expect(Object.keys(journal(real))).toEqual([keychainAccount(real, "credentials", "token")]);

    const bounded = fakeCredentialManager(), vault = new WindowsCredentialVault(real, "credentials", bounded.run);
    await expect(() => vault.set("big", "x".repeat(256 * 1024 + 1))).rejects.toThrow(/too long/);
    expect(bounded.calls).toHaveLength(0);
  });

  it("keeps a value longer than a credential blob encrypted in a file that only the credential opens", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-credmgr-"));
    const workspace = join(dir, "workspace"), fake = fakeCredentialManager(), vault = new WindowsCredentialVault(workspace, "credentials-mcp", fake.run), folder = entryDir(workspace, "credentials-mcp");
    const accountOf = (name: string) => keychainAccount(workspace, "credentials-mcp", name);
    const long = JSON.stringify({ access: "synthetic-access-".repeat(900), refresh: "갱신".repeat(400) });
    // Exactly the longest `v1:` value that still fits into a generic credential blob.
    const fits = "a".repeat(MAX_BLOB - 3), over = "a".repeat(MAX_BLOB - 2);
    await vault.set("fits", fits);
    expect(Buffer.from(fake.items.get(targetOf(workspace, "fits", "credentials-mcp"))!, "base64").toString("utf8")).toBe("v1:" + fits);
    expect(sealedFiles(workspace, "credentials-mcp")).toEqual([]);
    await vault.set("over", over);
    expect(sealedFiles(workspace, "credentials-mcp")).toEqual([expect.stringMatching(new RegExp(`^${accountOf("over")}\\.[0-9a-f]{16}\\.sealed$`))]);
    expect([await vault.get("fits"), await vault.get("over")]).toEqual([fits, over]);

    // A long value, larger than a blob and with text that is not printable ASCII, is sealed too.
    await vault.set("tokens", long);
    expect(await vault.get("tokens")).toBe(long);
    for (const value of [long, "x".repeat(9000)]) {
      await vault.set("tokens", value);
      expect(await vault.get("tokens")).toBe(value);
    }
    await vault.set("tokens", long);
    const sealedName = readdirSync(folder).find((file) => file.startsWith(accountOf("tokens")) && file.endsWith(".sealed"))!;
    const sealedPath = join(folder, sealedName);
    if (process.platform !== "win32") expect(statSync(sealedPath).mode & 0o777).toBe(0o600); // Windows has no file modes.
    expect([readFileSync(sealedPath), JSON.stringify([...fake.items])].some((text) => text.includes("synthetic-access"))).toBe(false);
    // Every credential blob is within CRED_MAX_CREDENTIAL_BLOB_SIZE; a long one holds `v3:<version>:<key>`.
    for (const data of fake.items.values()) expect(Buffer.from(data, "base64").length).toBeLessThanOrEqual(MAX_BLOB);
    expect(Buffer.from(fake.items.get(targetOf(workspace, "tokens", "credentials-mcp"))!, "base64").toString("utf8")).toMatch(/^v3:[0-9a-f]{16}:[A-Za-z0-9+/]{43}=$/);
    const names = readdirSync(folder).filter((name) => !name.startsWith(".")).sort();
    expect(names).toHaveLength(5);
    expect(names.filter((name) => name.endsWith(".json")).sort()).toEqual([accountOf("fits"), accountOf("over"), accountOf("tokens")].map((name) => `${name}.json`).sort());
    const sealedNames = names.filter((name) => name.endsWith(".sealed")).sort();
    expect(sealedNames).toHaveLength(2);
    expect(sealedNames[0]).toMatch(new RegExp(`^${accountOf("over")}\\.[0-9a-f]{16}\\.sealed$`));
    expect(sealedNames[1]).toMatch(new RegExp(`^${accountOf("tokens")}\\.[0-9a-f]{16}\\.sealed$`));

    // A changed file, and the one of another item, are refused and not taken for something else.
    await vault.set("other", long + " ");
    const good = readFileSync(sealedPath), bad = Buffer.from(good);
    bad[bad.length - 1]! ^= 1;
    const otherSealed = join(folder, readdirSync(folder).find((file) => file.startsWith(accountOf("other")) && file.endsWith(".sealed"))!);
    for (const file of [bad, good.subarray(0, 20), Buffer.alloc(0), readFileSync(otherSealed)]) {
      writeFileSync(sealedPath, file);
      await expect(() => vault.get("tokens")).rejects.toThrow("not one that Solum saved");
    }
    writeFileSync(sealedPath, good);
    expect(await vault.get("tokens")).toBe(long);
    // A short one in its place, removing it, and what a crash has left take the file along.
    await vault.set("tokens", "short");
    expect([await vault.get("tokens"), existsSync(sealedPath)]).toEqual(["short", false]);
    await vault.tidy([], new Date(Date.now() + 1000));
    expect([sealedFiles(workspace, "credentials-mcp").length, await vault.get("other")]).toEqual([0, undefined]);
    await vault.set("tokens", long); await vault.delete("tokens");
    expect([sealedFiles(workspace, "credentials-mcp"), fake.items.has(targetOf(workspace, "tokens", "credentials-mcp"))]).toEqual([[], false]);
  });

  it("fails closed on Credential Manager errors, a foreign or malformed item, a damaged index entry, and a save that does not read back", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-credmgr-"));
    const workspace = join(dir, "workspace");
    const account = keychainAccount(workspace, "credentials", "token"), target = targetOf(workspace, "token");

    const failing = fakeCredentialManager();
    failing.setFailGet(true);
    await expect(() => new WindowsCredentialVault(workspace, "credentials", failing.run).get("token")).rejects.toThrow(/cannot be read from Windows Credential Manager/);

    for (const raw of ["something-else", "v2:???", "v2:YR==", "v2:YQ", "v1:bad\u0001", "v3:0123456789abcdef:yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy="]) {
      const foreign = fakeCredentialManager();
      foreign.items.set(target, Buffer.from(raw, "utf8").toString("base64"));
      await expect(() => new WindowsCredentialVault(workspace, "credentials", foreign.run).get("token")).rejects.toThrow(/not one that Solum saved/);
    }

    const ignoresWrite = fakeCredentialManager();
    ignoresWrite.setIgnoreSet(true);
    await expect(() => new WindowsCredentialVault(workspace, "credentials", ignoresWrite.run).set("token", "value")).rejects.toThrow(/could not be saved/);
    expect(ignoresWrite.calls.filter(({ request }) => request.op === "get").length).toBe(1);

    const deleteBroken = fakeCredentialManager();
    deleteBroken.setFailDelete(true);
    await expect(() => new WindowsCredentialVault(workspace, "credentials", deleteBroken.run).delete("token")).rejects.toThrow(/could not be removed/);

    // A delete that reports success while the item is still there is not trusted.
    const deleteLies = fakeCredentialManager();
    deleteLies.items.set(target, "v1:value");
    const lyingRun: PowerShellRun = (args, input) => {
      const request = JSON.parse(input ?? "{}") as Record<string, unknown>;
      if (request.op === "delete") return { status: 0, stdout: JSON.stringify({ ok: true, deleted: true }), stderr: "" };
      return deleteLies.run(args, input);
    };
    await expect(() => new WindowsCredentialVault(workspace, "credentials", lyingRun).delete("token")).rejects.toThrow(/could not be removed/);
    expect(Object.keys(journal(workspace, "credentials"))).toEqual([account]);

    const missing = fakeCredentialManager();
    await new WindowsCredentialVault(workspace, "credentials", missing.run).delete("token");

    const unreachable: PowerShellRun = () => ({ status: 1, stdout: "", stderr: "powershell failed" });
    await expect(() => new WindowsCredentialVault(workspace, "credentials", unreachable).get("token")).rejects.toThrow(/cannot be read from Windows Credential Manager/);
    const noisy: PowerShellRun = (args, input) => ({ ...fakeCredentialManager().run(args, input), stderr: "a warning" });
    await expect(() => new WindowsCredentialVault(workspace, "credentials", noisy).set("token", "value")).rejects.toThrow(/could not be saved/);

    // A damaged entry fails closed for that item and is left untouched by tidy; other names are not blocked.
    const corruptAccount = keychainAccount(workspace, "credentials", "orphan");
    mkdirSync(entryDir(workspace), { recursive: true });
    writeFileSync(entryFile(workspace, corruptAccount), "{not json", "utf8");
    const fake = fakeCredentialManager();
    fake.items.set(targetOf(workspace, "orphan"), "v1:old");
    const vault = new WindowsCredentialVault(workspace, "credentials", fake.run);
    await expect(() => vault.set("orphan", "value")).rejects.toThrow(/index cannot be read/);
    await expect(() => vault.get("orphan")).rejects.toThrow(/index cannot be read/);
    await vault.tidy([], new Date(Date.now() + 60_000));
    expect(fake.items.size).toBe(1);
    expect(readFileSync(entryFile(workspace, corruptAccount), "utf8")).toBe("{not json");
    await vault.set("new", "value");
    expect(fake.items.size).toBe(2);
    expect(readEntry(workspace, keychainAccount(workspace, "credentials", "new"))).toMatchObject({ createdAt: expect.any(Number) });
  });

  it("keeps the previous password and its sealed file when a save fails", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-credmgr-"));
    const workspace = join(dir, "workspace"), fake = fakeCredentialManager(), vault = new WindowsCredentialVault(workspace, "credentials", fake.run);
    await vault.set("token", "first");
    fake.setFailSet(true);
    await expect(() => vault.set("token", "second")).rejects.toThrow(/could not be saved/);
    fake.setFailSet(false);
    expect(await vault.get("token")).toBe("first");

    const long = "long-value-".repeat(400), longer = "longer-value-".repeat(400);
    await vault.set("tokens", long);
    const before = sealedFiles(workspace);
    expect(before).toHaveLength(1);
    fake.setFailSet(true);
    await expect(() => vault.set("tokens", longer)).rejects.toThrow(/could not be saved/);
    fake.setFailSet(false);
    expect(await vault.get("tokens")).toBe(long);
    expect(sealedFiles(workspace)).toEqual(before);

    // A save that cannot be read back removes the new sealed file it wrote and keeps the old one.
    await vault.set("tokens", long);
    const after = sealedFiles(workspace);
    const ignoresWrite = fakeCredentialManager();
    ignoresWrite.items.set(targetOf(workspace, "tokens"), fake.items.get(targetOf(workspace, "tokens"))!);
    ignoresWrite.setIgnoreSet(true);
    const failingVault = new WindowsCredentialVault(workspace, "credentials", ignoresWrite.run);
    await expect(() => failingVault.set("tokens", longer)).rejects.toThrow(/could not be saved/);
    expect(sealedFiles(workspace)).toEqual(after);
    expect(await vault.get("tokens")).toBe(long);
  });

  it("takes away only old, unused items this vault wrote, never other credentials", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-credmgr-"));
    const workspace = join(dir, "workspace");
    let clock = Date.parse("2026-12-29T00:00:00Z");
    const fake = fakeCredentialManager(), vault = new WindowsCredentialVault(workspace, "credentials", fake.run, () => clock);
    const account = (name: string) => keychainAccount(workspace, "credentials", name);
    await vault.set("orphan", "left by a crash");
    await vault.set("live", "still used");
    clock += 2 * 60 * 60 * 1000;
    await vault.set("new-orphan", "just saved");
    // Other credentials in the same store, including another workspace's item and an app that is not Solum, are not in our index.
    const otherWorkspace = targetOf(join(dir, "other"), "orphan");
    fake.items.set(otherWorkspace, Buffer.from("v1:other-workspace").toString("base64"));
    fake.items.set("other-app", Buffer.from("v1:not-solum").toString("base64"));
    await vault.tidy(["live"], new Date(clock - 60 * 60 * 1000));
    expect(fake.items.has(targetOf(workspace, "orphan"))).toBe(false);
    expect(fake.items.has(targetOf(workspace, "live"))).toBe(true);
    expect(fake.items.has(targetOf(workspace, "new-orphan"))).toBe(true);
    expect(fake.items.has(otherWorkspace)).toBe(true);
    expect(fake.items.has("other-app")).toBe(true);
    expect(Object.keys(journal(workspace)).sort()).toEqual([account("live"), account("new-orphan")].sort());
    // No listing of the whole store is ever asked for.
    expect(fake.calls.some(({ request }) => request.op === "list" || request.op === "enumerate")).toBe(false);
  });

  it("keeps an item in the index when removal fails and tries again next time", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-credmgr-"));
    const workspace = join(dir, "workspace"), fake = fakeCredentialManager(), vault = new WindowsCredentialVault(workspace, "credentials", fake.run);
    await vault.set("orphan", "left");
    const account = keychainAccount(workspace, "credentials", "orphan");
    fake.setFailDelete(true);
    await vault.tidy([], new Date(Date.now() + 60_000));
    expect(fake.items.has(targetOf(workspace, "orphan"))).toBe(true);
    expect(journal(workspace)[account]?.createdAt).toBeTypeOf("number");
    fake.setFailDelete(false);
    await vault.tidy([], new Date(Date.now() + 60_000));
    expect(fake.items.has(targetOf(workspace, "orphan"))).toBe(false);
    expect(journal(workspace)).toEqual({});
  });

  it.skipIf(process.platform === "win32")("fails closed when the index folder or its base was replaced by a link", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-credmgr-"));
    const workspace = join(dir, "workspace"), elsewhere = join(dir, "elsewhere"), fake = fakeCredentialManager();
    mkdirSync(workspace, { recursive: true });
    mkdirSync(elsewhere, { recursive: true });
    symlinkSync(elsewhere, join(workspace, ".solum-keyring"));
    expect(hasCredentialManagerIndex(workspace, "credentials")).toBe(true);
    const vault = new WindowsCredentialVault(workspace, "credentials", fake.run);
    await expect(() => vault.set("token", "value")).rejects.toThrow(/index cannot be read/);
    await expect(() => vault.get("token")).rejects.toThrow(/index cannot be read/);
    expect(fake.calls).toHaveLength(0);
  });
});

describe("Credentials with the Windows Credential Manager vault", () => {
  it("stores in the store, cleans up old unused items through removeUnused, and leaves no password file in the workspace", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-credmgr-"));
    const workspace = join(dir, "workspace"), fake = fakeCredentialManager();
    const vault = new WindowsCredentialVault(workspace, "credentials", fake.run), credentials = new Credentials(workspace, "credentials", vault);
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
    const oldVault = new WindowsCredentialVault(workspace, "credentials", fake.run, () => Date.now() - 2 * 60 * 60 * 1000);
    await new Credentials(workspace, "credentials", oldVault).add("orphan", "left by a crash");
    expect(fake.items.size).toBe(1);
    await credentials.removeUnused([]);
    expect(fake.items.size).toBe(0);
    await credentials.add("messenger-token", "synthetic-secret-value");
    await credentials.delete("messenger-token");
    expect(await credentials.get("messenger-token")).toBeUndefined();
    expect(fake.items.size).toBe(0);
  });

  it("moves a password saved as a file into the Credential Manager on first read, and keeps the file when the save fails", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-credmgr-"));
    const workspace = join(dir, "workspace"), fake = fakeCredentialManager(), file = join(workspace, "credentials", "old-token");
    mkdirSync(join(workspace, "credentials"), { recursive: true, mode: 0o700 });
    writeFileSync(file, "legacy-secret", { mode: 0o600 });
    const credentials = new Credentials(workspace, "credentials", new WindowsCredentialVault(workspace, "credentials", fake.run));
    expect(await credentials.get("old-token")).toBe("legacy-secret");
    expect(existsSync(file)).toBe(false);
    expect(await credentials.get("old-token")).toBe("legacy-secret");
    expect([...fake.items.values()]).toEqual([Buffer.from("v1:legacy-secret").toString("base64")]);
    expect(journal(workspace)[keychainAccount(workspace, "credentials", "old-token")]?.createdAt).toBeTypeOf("number");

    const other = join(workspace, "credentials-mcp");
    mkdirSync(other, { recursive: true, mode: 0o700 });
    writeFileSync(join(other, "other-token"), "kept-until-saved", { mode: 0o600 });
    const failing = fakeCredentialManager();
    failing.setFailSet(true);
    const second = new Credentials(workspace, "credentials-mcp", new WindowsCredentialVault(workspace, "credentials-mcp", failing.run));
    await expect(() => second.get("other-token")).rejects.toThrow(/could not be saved/);
    expect(readFileSync(join(other, "other-token"), "utf8")).toBe("kept-until-saved");
  });

  it("replaces a legacy file when adding, fails closed, and uses files only off Windows or under test", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-credmgr-"));
    const fake = fakeCredentialManager(), workspace = join(dir, "workspace");
    mkdirSync(join(workspace, "credentials"), { recursive: true, mode: 0o700 });
    writeFileSync(join(workspace, "credentials", "token"), "old", { mode: 0o600 });
    const credentials = new Credentials(workspace, "credentials", new WindowsCredentialVault(workspace, "credentials", fake.run));
    await credentials.add("token", "new value");
    expect(await credentials.get("token")).toBe("new value");
    expect(existsSync(join(workspace, "credentials", "token"))).toBe(false);

    const failing = fakeCredentialManager();
    failing.setFailSet(true);
    const failingCredentials = new Credentials(workspace, "credentials-mcp", new WindowsCredentialVault(workspace, "credentials-mcp", failing.run));
    await expect(() => failingCredentials.add("token", "secret")).rejects.toThrow(/could not be saved/);
    expect(existsSync(join(workspace, "credentials-mcp", "token"))).toBe(false);

    // Without a vault the private file is used as before.
    const file = new Credentials(workspace, "credentials-file");
    await file.add("token", "file-secret");
    expect(await file.get("token")).toBe("file-secret");
    expect(readFileSync(join(workspace, "credentials-file", "token"), "utf8")).toBe("file-secret");
  });
});

describe("choosing the Credential Manager on Windows", () => {
  const rootWithPowerShell = (root: string) => {
    const dirs = join(root, "System32", "WindowsPowerShell", "v1.0");
    mkdirSync(dirs, { recursive: true });
    const path = join(dirs, "powershell.exe");
    writeFileSync(path, "");
    return path;
  };

  it("probes through Windows PowerShell and reads nothing but a clean ping answer", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-credmgr-"));
    const root = join(dir, "Windows"), env = { SystemRoot: root };
    expect(findPowerShell(env)).toBeUndefined();
    expect(await credentialManagerAvailable(env)).toBe(false);
    const tool = rootWithPowerShell(root);
    expect(findPowerShell(env)).toBe(tool);
    expect(findPowerShell({})).toBeUndefined();
    expect(findPowerShell({ windir: root })).toBe(tool);

    const fake = fakeCredentialManager();
    expect(await credentialManagerAvailable(env, fake.run)).toBe(true);
    expect(fake.calls[0]!.request).toEqual({ op: "ping" });
    expect(fake.calls[0]!.args.slice(0, 6)).toEqual(["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand"]);
    // A message on stderr, a failed exit, an unreadable answer or a wrong answer is not a usable Credential Manager.
    fake.setStderrOnPing(true);
    expect(await credentialManagerAvailable(env, fake.run)).toBe(false);
    fake.setStderrOnPing(false);
    fake.setBrokenStdout(true);
    expect(await credentialManagerAvailable(env, fake.run)).toBe(false);
    expect(await credentialManagerAvailable(env, () => ({ status: 1, stdout: JSON.stringify({ ok: false, code: 5, message: "denied" }), stderr: "" }))).toBe(false);
    expect(await credentialManagerAvailable(env, () => ({ status: 0, stdout: JSON.stringify({ ok: true, op: "other" }), stderr: "" }))).toBe(false);
    expect(await credentialManagerAvailable(env, () => ({ status: 1, stdout: "", stderr: "" }))).toBe(false);
    expect(await credentialManagerAvailable(env, () => ({ status: 0, stdout: JSON.stringify({ ok: true, op: "ping" }), stderr: "" }))).toBe(true);
  });

  it("returns a WindowsCredentialVault only on Windows with a reachable store, keeps files under test or on request, and stays on the store after a restart", async () => {
    dir = mkdtempSync(join(tmpdir(), "solum-credmgr-"));
    const root = join(dir, "Windows"), env = { SystemRoot: root };
    rootWithPowerShell(root);
    const workspace = join(dir, "workspace");
    const fake = fakeCredentialManager();
    const vault = await systemVault(workspace, "credentials", "win32", env, fake.run);
    expect(vault).toBeInstanceOf(WindowsCredentialVault);
    expect(await systemVault(workspace, "credentials", "win32", { ...env, SOLUM_CREDENTIALS: "file" }, fake.run)).toBeUndefined();
    expect(await systemVault(workspace, "credentials", "win32", { ...env, NODE_ENV: "test" }, fake.run)).toBeUndefined();
    expect(await systemVault(workspace, "credentials", "win32", { ...env, VITEST: "true" }, fake.run)).toBeUndefined();
    // No Windows PowerShell: a fresh workspace keeps files, as on a headless Linux system.
    expect(await systemVault(workspace, "credentials", "win32", {}, fake.run)).toBeUndefined();
    expect(await systemVault(workspace, "credentials", "win32", { PATH: dir }, fake.run)).toBeUndefined();
    // The other platforms are unaffected.
    expect(await systemVault(workspace, "credentials", "win32", env, () => ({ status: 0, stdout: JSON.stringify({ ok: true, op: "ping" }), stderr: "" }))).toBeInstanceOf(WindowsCredentialVault);
    expect(await systemVault(workspace, "credentials", "linux", env, fake.run)).toBeUndefined();
    expect(await systemVault(workspace, "credentials", "darwin", env, fake.run)).toBeInstanceOf(Object);

    // First start: the store works and one token is saved there (its index entry exists).
    const credentials = new Credentials(workspace, "credentials", vault!);
    await credentials.add("token", "stored-in-store");
    const account = keychainAccount(workspace, "credentials", "token");
    expect(journal(workspace)[account]).toBeDefined();
    expect(hasCredentialManagerIndex(workspace, "credentials")).toBe(true);
    expect(hasCredentialManagerIndex(join(dir, "fresh"), "credentials")).toBe(false);
    // Next start: the probe fails (Windows PowerShell missing or broken), but the folder already used the store.
    const down: PowerShellRun = () => ({ status: 1, stdout: "", stderr: "powershell failed" });
    expect(await credentialManagerAvailable(env, down)).toBe(false);
    const stuck = await systemVault(workspace, "credentials", "win32", env, down);
    expect(stuck).toBeInstanceOf(WindowsCredentialVault);
    // It fails closed: no missing token, no plaintext replacement and no "removed" answer while the item stays.
    const closed = new Credentials(workspace, "credentials", stuck);
    await expect(() => closed.get("token")).rejects.toThrow(/Windows Credential Manager/);
    await expect(() => closed.add("token", "new-plaintext")).rejects.toThrow(/Windows Credential Manager/);
    expect(existsSync(join(workspace, "credentials", "token"))).toBe(false);
    await expect(() => closed.delete("token")).rejects.toThrow(/Windows Credential Manager/);
    expect(journal(workspace)[account]).toBeDefined();
    expect(fake.items.get(targetOf(workspace, "token"))).toBe(Buffer.from("v1:stored-in-store").toString("base64"));
    // The explicit file choice and a folder that never used the store still keep files when it is not reachable.
    expect(await systemVault(workspace, "credentials", "win32", { ...env, SOLUM_CREDENTIALS: "file" }, down)).toBeUndefined();
    expect(await systemVault(workspace, "credentials-mcp", "win32", env, down)).toBeUndefined();
  });
});
