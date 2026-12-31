import { spawn } from "node:child_process";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { createCipheriv, randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it as each, vi } from "vitest";
import { KeychainVault, keychainAccount, type SecurityRun } from "./keychain.js";

/** Only a Mac has this keychain, and the folder beside it is checked by file modes, which Windows does not have. */
const it = each.skipIf(process.platform === "win32");

/** Every step that changes something asks here first, so that a test can stop the vault in front of it or right after it. */
const steps = vi.hoisted(() => ({ at: 0, stopAt: 0, after: false, dead: false, crash: false, on: false, read: 0 }));
function step<T>(work: () => T): T {
  if (!steps.on) return work();
  if (steps.dead) throw new Error("stopped");
  const now = ++steps.at === steps.stopAt;
  if (now && steps.after) work();
  if (now) { steps.dead = steps.crash; throw new Error("stopped"); }
  return work();
}
vi.mock("node:fs", async (original) => {
  const real = await original<typeof import("node:fs")>();
  const stepped = <A extends unknown[], R>(work: (...args: A) => R) => (...args: A) => step(() => work(...args));
  return { ...real, writeFileSync: stepped(real.writeFileSync), renameSync: stepped(real.renameSync), rmSync: stepped(real.rmSync),
    readSync: (...args: Parameters<typeof real.readSync>) => { const count = real.readSync(...args); steps.read += count; return count; },
    readFileSync: (...args: Parameters<typeof real.readFileSync>) => { const read = real.readFileSync(...args); steps.read += read.length; return read; } };
});

const FOLDER = "credentials-mcp", OLD = "old-token-".repeat(900), NEW = "new-token-".repeat(1200), LATER = new Date(Date.now() + 60_000);
let dir: string, workspace: string, items: Map<string, string>, hook: ((command: string, done: boolean) => void | Promise<void>) | undefined, refuse: boolean;

const run: SecurityRun = async (args, input = "") => {
  if (args[0] === "default-keychain") return { status: 0, stdout: `"/synthetic/keychain-db"\n`, stderr: "" };
  const command = args[0] === "-i" ? "add" : args[0]!.split("-")[0]!, account = args[args.indexOf("-a") + 1]!;
  await hook?.(command, false);
  const result = command === "find" ? { status: items.has(account) ? 0 : 44, stdout: (items.get(account) ?? "") + "\n" } : step(() => {
    if (command === "delete") return { status: items.delete(account) ? 0 : 44, stdout: "" };
    if (refuse) return { status: 1, stdout: "" };
    const [, name, hex] = /-a "([^"]+)" -X ([0-9a-f]+) /.exec(input)!;
    items.set(name!, Buffer.from(hex!, "hex").toString());
    return { status: 0, stdout: "" };
  });
  await hook?.(command, true);
  return { ...result, stderr: "" };
};
const vault = () => new KeychainVault(workspace, FOLDER, run), folder = () => join(workspace, ".solum-keychain", FOLDER);
const account = (name: string) => keychainAccount(workspace, FOLDER, name);
/** Without the lock, which is always there and always empty. */
const files = (end = "") => readdirSync(folder()).filter((name) => name.endsWith(end) && name !== ".lock"), sealed = (name = "token") => files(".sealed").filter((file) => file.startsWith(account(name) + "."));
/** Does something once, at one moment of what is going on. */
const once = (command: string, done: boolean, work: () => void | Promise<unknown>) => {
  hook = async (now, was) => { if (now === command && was === done) { hook = undefined; await work(); } };
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-keychain-steps-"));
  workspace = join(dir, "workspace"); items = new Map(); hook = undefined; refuse = false;
  Object.assign(steps, { at: 0, stopAt: 0, after: false, dead: false, crash: false, on: false, read: 0 });
});
afterEach(() => { steps.on = false; rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

describe("replacing a saved password", () => {
  const kinds = [["long by long", OLD, NEW], ["long by short", OLD, "new"], ["short by long", "old", NEW], ["short by short", "old", "new"]] as const;

  it.each(kinds)("keeps the old one readable when the keychain refuses the new one: %s", async (_, before, after) => {
    await vault().set("token", before);
    const had = files();
    refuse = true;
    await expect(() => vault().set("token", after)).rejects.toThrow("could not be saved");
    expect([await vault().get("token"), files()]).toEqual([before, had]);
    refuse = false;
    await vault().set("token", after);
    expect([await vault().get("token"), sealed().length]).toEqual([after, Number(after.length > 100)]);
  });

  it.each(kinds)("has the old one or the new one after a failure at any step, and tidies what is left: %s", async (_, before, after) => {
    for (const crash of [true, false]) for (const late of [false, true]) {
      let stopped = 0;
      for (let stopAt = 1; ; stopAt++) {
        rmSync(workspace, { recursive: true, force: true }); items.clear();
        await vault().set("token", before);
        Object.assign(steps, { at: 0, stopAt, after: late, dead: false, crash, on: true });
        try { await vault().set("token", after); } catch { stopped++; }
        steps.on = false;
        if (steps.at < stopAt) break;
        const now = await vault().get("token");
        expect([before, after]).toContain(now);
        await vault().tidy(["token"], LATER);
        expect(await vault().get("token")).toBe(now);
        expect([files().length, sealed().length]).toEqual(now!.length > 100 ? [2, 1] : [1, 0]);
        // And when nobody uses it any more, nothing stays.
        await vault().tidy([], LATER);
        expect([files(), items.size]).toEqual([[], 0]);
      }
      expect(stopped).toBeGreaterThanOrEqual(3);
    }
  });

  it("keeps what the keychain has taken although it said no, or cannot be asked right after", async () => {
    await vault().set("token", OLD);
    const claims: SecurityRun = async (args, input) => ({ ...await run(args, input), ...(args[0] === "-i" && { status: 1 }) });
    await expect(() => new KeychainVault(workspace, FOLDER, claims).set("token", NEW)).rejects.toThrow("could not be saved");
    expect(await vault().get("token")).toBe(NEW);
    once("add", true, () => { hook = () => { throw new Error("locked"); }; });
    await expect(() => vault().set("token", OLD)).rejects.toThrow("locked");
    hook = undefined;
    expect(await vault().get("token")).toBe(OLD);
    await vault().tidy(["token"], LATER);
    expect([await vault().get("token"), sealed().length]).toEqual([OLD, 1]);
  });

  it("removes everything after a removal that failed at any step", async () => {
    for (const late of [false, true]) for (let stopAt = 1; ; stopAt++) {
      await vault().set("token", OLD);
      Object.assign(steps, { at: 0, stopAt, after: late, dead: false, crash: true, on: true });
      try { await vault().delete("token"); } catch { /* Looked at below. */ }
      steps.on = false;
      if (steps.at < stopAt) break;
      expect([OLD, undefined]).toContain(await vault().get("token"));
      await vault().tidy([], LATER);
      expect([files(), items.size]).toEqual([[], 0]);
    }
  });
});

describe("what is left behind", () => {
  it("goes only when it is old and the keychain names another file", async () => {
    await vault().set("token", OLD);
    const [used] = sealed(), left = `${account("token")}.${"0".repeat(16)}.sealed`, half = `.${account("token")}.1.00000000.new`;
    for (const name of [left, half]) writeFileSync(join(folder(), name), "left");
    const hourAgo = new Date(Date.now() - 60 * 60_000);
    await vault().tidy(["token"], hourAgo);
    expect(files()).toHaveLength(4); // Young, so it can be a save that goes on.
    for (const name of [left, half, used!]) utimesSync(join(folder(), name), 1, 1);
    // A keychain that is locked, or that has lost the item, does not say which one counts.
    const kept = new Map(items);
    hook = () => { throw new Error("locked"); };
    await expect(vault().tidy(["token"], hourAgo)).rejects.toThrow("locked");
    hook = undefined; items.clear();
    await vault().tidy(["token"], hourAgo);
    expect(sealed().sort()).toEqual([left, used].sort());
    items = kept;
    await vault().tidy(["token"], hourAgo);
    expect([sealed(), files().length, await vault().get("token")]).toEqual([[used], 2, OLD]);
  });
});

describe("two at once", () => {
  const busy = "being changed by another Solum";
  const other = () => new KeychainVault(workspace, FOLDER, run, Date.now, 0);
  const changes = { save: () => other().set("token", NEW), "save another": () => other().set("another", "x"), remove: () => other().delete("token") };

  it.each(Object.entries(changes))("goes one after the other: %s in the middle of a change", async (_, change) => {
    for (const command of ["find", "add"]) for (const done of [false, true]) for (const value of [OLD, "short"]) {
      rmSync(workspace, { recursive: true, force: true }); items.clear();
      await vault().set("token", "before ".repeat(500));
      let met = 0;
      once(command, done, async () => { met++; await expect(change).rejects.toThrow(busy); await other().tidy([], LATER); });
      await new KeychainVault(workspace, FOLDER, run, Date.now, 0).set("token", value);
      expect([met, await vault().get("token"), items.size, sealed().length]).toEqual([1, value, 1, Number(value === OLD)]);
    }
    for (const done of [false, true]) {
      await vault().set("token", OLD);
      once("delete", done, () => expect(change).rejects.toThrow(busy));
      await other().delete("token");
      expect([files(), items.size]).toEqual([[], 0]);
    }
  }, 60_000);

  it("keeps an item in its keychain when the default changes while it is removed and saved again", async () => {
    const put: string[] = [];
    let now = "/synthetic/first";
    const spying: SecurityRun = (args, input) => {
      if (args[0] === "default-keychain") return { status: 0, stdout: `"${now}"\n`, stderr: "" };
      if (args[0] === "-i") put.push(/ "([^"]+)"\n$/.exec(input!)![1]!);
      return run(args, input);
    };
    const one = () => new KeychainVault(workspace, FOLDER, spying, Date.now, 0);
    await one().set("token", "old");
    now = "/synthetic/second";
    once("delete", true, () => expect(() => one().set("token", "new")).rejects.toThrow(busy));
    await one().delete("token");
    await one().set("token", "new"); await one().set("token", "newer");
    expect(put).toEqual(["/synthetic/first", "/synthetic/second", "/synthetic/second"]);
    await one().tidy([], LATER);
    expect([files(), items.size]).toEqual([[], 0]);
  });

  it("waits for another process, and for none that has ended", async () => {
    await vault().set("token", "old");
    const holder = spawn(process.execPath, ["--no-warnings", "-e", `
      const lock = new (require("node:sqlite").DatabaseSync)(process.argv[1]);
      lock.exec("BEGIN IMMEDIATE"); console.log("held"); setTimeout(() => process.kill(process.pid, "SIGKILL"), 400);`, join(folder(), ".lock")], { stdio: ["ignore", "pipe", "inherit"] });
    const ended = new Promise((resolve) => holder.on("close", resolve));
    await new Promise((resolve) => holder.stdout.once("data", resolve));
    await expect(() => other().set("token", "new")).rejects.toThrow(busy);
    expect(await vault().get("token")).toBe("old");
    await vault().set("token", "new");
    expect(await vault().get("token")).toBe("new");
    await ended;
  });

  it("reads the new one when the old one is replaced in the middle of reading, and does not tidy what was just saved again", async () => {
    await vault().set("token", OLD);
    once("find", true, () => vault().set("token", NEW));
    expect(await vault().get("token")).toBe(NEW);
    const old = new KeychainVault(workspace, FOLDER, run, () => 1), hourAgo = new Date(Date.now() - 60 * 60_000);
    for (const name of ["a", "b"]) await old.set(name, OLD);
    // Between two items, another one can save.
    const { alone } = KeychainVault.prototype as unknown as { alone(work: () => unknown): unknown };
    const spy = vi.spyOn(KeychainVault.prototype as unknown as { alone: typeof alone }, "alone").mockImplementationOnce(async function (this: unknown, work) {
      const result = await alone.call(this, work);
      for (const name of ["a", "b"]) await vault().set(name, NEW);
      return result;
    });
    await vault().tidy(["token"], hourAgo);
    spy.mockRestore();
    expect([await vault().get("a"), await vault().get("b"), files(".json").length]).toEqual([NEW, NEW, 3]);
  });
});

describe("the folder with the list", () => {
  const unreadable = "index cannot be read", moved = "was replaced in the middle";
  const other = () => new KeychainVault(workspace, FOLDER, run, Date.now, 0);

  it("takes no lock that is a link, has another name too, or is no file, and touches neither the keychain nor what it leads to", async () => {
    await vault().set("token", "old");
    const lock = join(folder(), ".lock"), elsewhere = join(dir, "elsewhere.db");
    const database = new DatabaseSync(elsewhere);
    database.exec("CREATE TABLE theirs (a)"); database.close();
    const had = readFileSync(elsewhere);
    for (const put of [() => symlinkSync(elsewhere, lock), () => symlinkSync(join(dir, "nowhere"), lock), () => linkSync(elsewhere, lock), () => mkdirSync(lock)]) {
      rmSync(lock, { recursive: true });
      put();
      const seen: string[] = [];
      hook = (command) => { seen.push(command); };
      for (const change of [() => vault().set("token", "new"), () => vault().delete("token")]) await expect(change).rejects.toThrow(unreadable);
      await vault().tidy([], LATER);
      hook = undefined;
      expect([seen, await vault().get("token"), readFileSync(elsewhere).equals(had), existsSync(join(dir, "nowhere"))]).toEqual([[], "old", true, false]);
    }
  });

  it("is a folder of its own, which only its owner opens, though the way to the workspace can be a link", async () => {
    await vault().set("token", OLD);
    for (const path of [folder(), join(workspace, ".solum-keychain")]) {
      chmodSync(path, 0o755);
      await vault().set("token", OLD);
      expect(statSync(path).mode & 0o777).toBe(0o700);
      renameSync(path, join(dir, "real")); symlinkSync(join(dir, "real"), path);
      const had = files();
      for (const use of [() => vault().get("token"), () => vault().set("token", "new"), () => vault().delete("token")]) await expect(use).rejects.toThrow(unreadable);
      await vault().tidy([], LATER);
      expect([files(), items.size]).toEqual([had, 1]);
      rmSync(path); renameSync(join(dir, "real"), path);
    }
    symlinkSync(workspace, join(dir, "alias"));
    const alias = new KeychainVault(join(dir, "alias"), FOLDER, run, Date.now, 0);
    expect(await alias.get("token")).toBe(OLD);
    once("add", false, () => expect(() => other().delete("token")).rejects.toThrow("another Solum"));
    await alias.set("token", NEW);
    expect([await vault().get("token"), items.size, sealed().length]).toEqual([NEW, 1, 1]);
  });

  /** As a restore does: what was there goes aside, and another Solum goes on in the new one. */
  const replace = (path: string, value: string) => async () => { renameSync(path, path + "-before"); mkdirSync(workspace, { recursive: true }); await vault().set("token", value); };

  it("keeps what another Solum saved in a new one, when the one of a change was moved away", async () => {
    for (const where of [folder, () => join(workspace, ".solum-keychain"), () => workspace]) for (const value of [NEW, "short"]) {
      const changes = [["delete", () => other().delete("token")], ["add", () => other().set("token", "mine ".repeat(900))], ["add", () => other().set("token", "mine")]] as const;
      for (const [command, change] of changes) for (const [at, done] of [["find", true], [command, false], [command, true]] as const) {
        rmSync(workspace, { recursive: true, force: true }); rmSync(where() + "-before", { recursive: true, force: true }); items.clear();
        await vault().set("token", OLD);
        once(at, done, replace(where(), value));
        await expect(change).rejects.toThrow(moved);
        // Between the last look and the keychain itself, nobody can look again. Then the item can be gone, but never the entry.
        expect([files(".json").length, sealed().length]).toEqual([1, Number(value === NEW)]);
        if (done) expect(await vault().get("token")).toBe(value);
        await vault().tidy([], LATER);
        expect([files(), items.size]).toEqual([[], 0]);
      }
    }
  });

  it("does not report a short save or a delete without a journal as done when the folder was replaced during the last read-back", async () => {
    // A short value has no sealed file, so the first time the keychain is asked in this save is the read-back after the add.
    await vault().set("token", "old");
    expect(sealed()).toHaveLength(0);
    once("find", true, replace(folder(), "theirs"));
    await expect(() => vault().set("token", "mine")).rejects.toThrow(moved);
    expect([await vault().get("token"), files(".json").length, sealed().length]).toEqual(["theirs", 1, 0]);
    await vault().tidy([], LATER);
    expect([files(), items.size]).toEqual([[], 0]);

    // Same for a delete whose journal entry is already gone: the delete command answered, then the folder was replaced.
    rmSync(folder() + "-before", { recursive: true, force: true });
    await vault().set("token", "old");
    for (const name of files(".json")) rmSync(join(folder(), name));
    once("delete", true, replace(folder(), "theirs"));
    await expect(() => vault().delete("token")).rejects.toThrow(moved);
    expect([await vault().get("token"), files(".json").length, sealed().length]).toEqual(["theirs", 1, 0]);
    await vault().tidy([], LATER);
    expect([files(), items.size]).toEqual([[], 0]);
  });

  it("is not used when it was replaced while a change waited for it", async () => {
    await vault().set("token", "old");
    const holder = spawn(process.execPath, ["--no-warnings", "-e", `
      const [path, folder] = process.argv.slice(1), fs = require("node:fs"), lock = new (require("node:sqlite").DatabaseSync)(path);
      lock.exec("BEGIN IMMEDIATE"); console.log("held");
      setTimeout(() => { fs.renameSync(folder, folder + "-before"); fs.mkdirSync(folder, { mode: 0o700 }); process.exit(); }, 400);`, join(folder(), ".lock"), folder()], { stdio: ["ignore", "pipe", "inherit"] });
    const ended = new Promise((resolve) => holder.on("close", resolve));
    await new Promise((resolve) => holder.stdout.once("data", resolve));
    await expect(() => vault().set("token", "new")).rejects.toThrow(moved);
    await ended;
    expect([files(), [...items.values()]]).toEqual([[], ["v1:old"]]);
    await vault().set("token", "new");
    expect(await vault().get("token")).toBe("new");
  });
});

describe("an encrypted file that is not the right one", () => {
  it("is refused when two were swapped, also between versions of the same item", async () => {
    await vault().set("a", OLD); await vault().set("b", NEW);
    const [a, b] = [sealed("a")[0]!, sealed("b")[0]!].map((name) => join(folder(), name));
    renameSync(a!, a + "x"); renameSync(b!, a!); renameSync(a + "x", b!);
    for (const name of ["a", "b"]) await expect(() => vault().get(name)).rejects.toThrow("not one that Solum saved");
    // Also with the right key, which opens it only under its own name.
    await vault().set("a", OLD);
    const file = join(folder(), sealed("a").find((name) => items.get(account("a"))!.includes(name.split(".")[1]!))!), other = "f".repeat(16);
    renameSync(file, join(folder(), `${account("a")}.${other}.sealed`));
    items.set(account("a"), items.get(account("a"))!.replace(/^v3:[0-9a-f]+/, "v3:" + other));
    await expect(() => vault().get("a")).rejects.toThrow("not one that Solum saved");
    items.set(account("a"), `v3:../../../${other}:${randomBytes(32).toString("base64")}`);
    await expect(() => vault().get("a")).rejects.toThrow("not one that Solum saved");
  });

  it("is refused when it is too long, without reading it", async () => {
    await vault().set("token", "x".repeat(256 * 1024));
    expect(await vault().get("token")).toHaveLength(256 * 1024);
    const name = sealed()[0]!, version = name.split(".")[1]!, key = Buffer.from(items.get(account("token"))!.split(":")[2]!, "base64"), nonce = randomBytes(12);
    // Everything else about this one is right.
    const cipher = createCipheriv("aes-256-gcm", key, nonce).setAAD(Buffer.from(`${account("token")}.${version}`));
    const long = Buffer.concat([nonce, cipher.update("x".repeat(256 * 1024 + 1)), cipher.final(), cipher.getAuthTag()]);
    writeFileSync(join(folder(), name), long);
    const entry = readFileSync(join(folder(), files(".json")[0]!)).length;
    for (const size of [long.length, 1024 ** 3]) {
      truncateSync(join(folder(), name), size);
      steps.read = 0;
      await expect(() => vault().get("token")).rejects.toThrow("not one that Solum saved");
      expect(steps.read).toBe(entry);
    }
  });
});
