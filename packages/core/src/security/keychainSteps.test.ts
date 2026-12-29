import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { createCipheriv, randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeychainVault, keychainAccount, type SecurityRun } from "./keychain.js";

/** Every step that changes something asks here first, so that a test can stop the vault in front of it or right after it. */
const steps = vi.hoisted(() => ({ at: 0, stopAt: 0, after: false, dead: false, crash: false, on: false, read: 0, moving: undefined as undefined | ((to: string, done: boolean) => void) }));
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
  const move = stepped(real.renameSync);
  return { ...real, writeFileSync: stepped(real.writeFileSync), linkSync: stepped(real.linkSync),
    renameSync: (from: string, to: string) => { steps.moving?.(to, false); move(from, to); steps.moving?.(to, true); }, rmSync: stepped(real.rmSync),
    readSync: (...args: Parameters<typeof real.readSync>) => { const count = real.readSync(...args); steps.read += count; return count; },
    readFileSync: (...args: Parameters<typeof real.readFileSync>) => { const read = real.readFileSync(...args); steps.read += read.length; return read; } };
});

const FOLDER = "credentials-mcp", OLD = "old-token-".repeat(900), NEW = "new-token-".repeat(1200), LATER = new Date(Date.now() + 60_000);
let dir: string, workspace: string, items: Map<string, string>, hook: ((command: string, done: boolean) => void) | undefined, refuse: boolean;

const run: SecurityRun = (args, input = "") => {
  if (args[0] === "default-keychain") return { status: 0, stdout: `"/synthetic/keychain-db"\n`, stderr: "" };
  const command = args[0] === "-i" ? "add" : args[0]!.split("-")[0]!, account = args[args.indexOf("-a") + 1]!;
  hook?.(command, false);
  const result = command === "find" ? { status: items.has(account) ? 0 : 44, stdout: (items.get(account) ?? "") + "\n" } : step(() => {
    if (command === "delete") return { status: items.delete(account) ? 0 : 44, stdout: "" };
    if (refuse) return { status: 1, stdout: "" };
    const [, name, hex] = /-a "([^"]+)" -X ([0-9a-f]+) /.exec(input)!;
    items.set(name!, Buffer.from(hex!, "hex").toString());
    return { status: 0, stdout: "" };
  });
  hook?.(command, true);
  return { ...result, stderr: "" };
};
const vault = () => new KeychainVault(workspace, FOLDER, run), folder = () => join(workspace, ".solum-keychain", FOLDER);
const account = (name: string) => keychainAccount(workspace, FOLDER, name);
const files = (end = "") => readdirSync(folder()).filter((name) => name.endsWith(end)), sealed = (name = "token") => files(".sealed").filter((file) => file.startsWith(account(name) + "."));
/** Does something once, at one moment of what is going on. */
const once = (command: string, done: boolean, work: () => void) => {
  hook = (now, was) => { if (now === command && was === done) { hook = undefined; work(); } };
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-keychain-steps-"));
  workspace = join(dir, "workspace"); items = new Map(); hook = undefined; refuse = false;
  Object.assign(steps, { at: 0, stopAt: 0, after: false, dead: false, crash: false, on: false, read: 0, moving: undefined });
});
afterEach(() => { steps.on = false; rmSync(dir, { recursive: true, force: true }); });

describe("replacing a saved password", () => {
  const kinds = [["long by long", OLD, NEW], ["long by short", OLD, "new"], ["short by long", "old", NEW], ["short by short", "old", "new"]] as const;

  it.each(kinds)("keeps the old one readable when the keychain refuses the new one: %s", (_, before, after) => {
    vault().set("token", before);
    const had = files();
    refuse = true;
    expect(() => vault().set("token", after)).toThrow("could not be saved");
    expect([vault().get("token"), files()]).toEqual([before, had]);
    refuse = false;
    vault().set("token", after);
    expect([vault().get("token"), sealed().length]).toEqual([after, Number(after.length > 100)]);
  });

  it.each(kinds)("has the old one or the new one after a failure at any step, and tidies what is left: %s", (_, before, after) => {
    for (const crash of [true, false]) for (const late of [false, true]) {
      let stopped = 0;
      for (let stopAt = 1; ; stopAt++) {
        rmSync(workspace, { recursive: true, force: true }); items.clear();
        vault().set("token", before);
        Object.assign(steps, { at: 0, stopAt, after: late, dead: false, crash, on: true });
        try { vault().set("token", after); } catch { stopped++; }
        steps.on = false;
        if (steps.at < stopAt) break;
        const now = vault().get("token");
        expect([before, after]).toContain(now);
        vault().tidy(["token"], LATER);
        expect(vault().get("token")).toBe(now);
        expect([files().length, sealed().length]).toEqual(now!.length > 100 ? [2, 1] : [1, 0]);
        // And when nobody uses it any more, nothing stays.
        vault().tidy([], LATER);
        expect([files(), items.size]).toEqual([[], 0]);
      }
      expect(stopped).toBeGreaterThanOrEqual(3);
    }
  });

  it("keeps what the keychain has taken although it said no, or cannot be asked right after", () => {
    vault().set("token", OLD);
    const claims: SecurityRun = (args, input) => ({ ...run(args, input), ...(args[0] === "-i" && { status: 1 }) });
    expect(() => new KeychainVault(workspace, FOLDER, claims).set("token", NEW)).toThrow("could not be saved");
    expect(vault().get("token")).toBe(NEW);
    once("add", true, () => { hook = () => { throw new Error("locked"); }; });
    expect(() => vault().set("token", OLD)).toThrow("locked");
    hook = undefined;
    expect(vault().get("token")).toBe(OLD);
    vault().tidy(["token"], LATER);
    expect([vault().get("token"), sealed().length]).toEqual([OLD, 1]);
  });

  it("removes everything after a removal that failed at any step", () => {
    for (const late of [false, true]) for (let stopAt = 1; ; stopAt++) {
      vault().set("token", OLD);
      Object.assign(steps, { at: 0, stopAt, after: late, dead: false, crash: true, on: true });
      try { vault().delete("token"); } catch { /* Looked at below. */ }
      steps.on = false;
      if (steps.at < stopAt) break;
      expect([OLD, undefined]).toContain(vault().get("token"));
      vault().tidy([], LATER);
      expect([files(), items.size]).toEqual([[], 0]);
    }
  });
});

describe("a save while the same name is removed", () => {
  const entry = () => readFileSync(join(folder(), `${account("token")}.json`), "utf8");
  /** Once, right before or after a removal takes the entry of the index away. */
  const whenTaken = (done: boolean, work: () => void) => {
    steps.moving = (to, was) => { if (to.endsWith(".aside") && was === done) { steps.moving = undefined; work(); } };
  };

  it.each([["before", false], ["after", true]] as const)("keeps its entry, also in the same millisecond: right %s the old one is taken", (_, done) => {
    for (const value of ["new", NEW]) {
      const at = () => 5, one = () => new KeychainVault(workspace, FOLDER, run, at);
      one().set("token", "old");
      let written = "";
      whenTaken(done, () => { one().set("token", value); written = entry(); });
      one().delete("token");
      expect(written).not.toBe("");
      expect([entry(), one().get("token"), files(".aside")]).toEqual([written, value, []]);
      one().tidy(["token"], LATER);
      expect(one().get("token")).toBe(value);
      one().tidy([], LATER);
      expect([files(), items.size]).toEqual([[], 0]);
    }
  });

  it("finds an entry again that a crash has left aside, also in another keychain than the default", () => {
    vault().set("token", "old");
    let elsewhere = "";
    whenTaken(false, () => { vault().set("token", "new"); elsewhere = entry(); steps.moving = (to, was) => { if (was && to.endsWith(".aside")) throw new Error("stopped"); }; });
    expect(() => vault().delete("token")).toThrow("index cannot be read");
    steps.moving = undefined;
    expect(files(".aside")).toHaveLength(1);
    vault().tidy(["token"], new Date(0));
    expect([entry(), files(".aside"), vault().get("token")]).toEqual([elsewhere, [], "new"]);
  });

  it("does not put an old entry over a newer one", () => {
    vault().set("token", "old");
    const old = entry();
    vault().set("token", "new");
    const now = entry();
    writeFileSync(join(folder(), `.${account("token")}.00000000.aside`), old);
    vault().tidy(["token"], new Date(0));
    expect([entry(), files(".aside")]).toEqual([now, []]);
  });
});

describe("what is left behind", () => {
  it("goes only when it is old and the keychain names another file", () => {
    vault().set("token", OLD);
    const [used] = sealed(), left = `${account("token")}.${"0".repeat(16)}.sealed`, half = `.${account("token")}.1.00000000.new`;
    for (const name of [left, half]) writeFileSync(join(folder(), name), "left");
    const hourAgo = new Date(Date.now() - 60 * 60_000);
    vault().tidy(["token"], hourAgo);
    expect(files()).toHaveLength(4); // Young, so it can be a save that goes on.
    for (const name of [left, half, used!]) utimesSync(join(folder(), name), 1, 1);
    // A keychain that is locked, or that has lost the item, does not say which one counts.
    const kept = new Map(items);
    hook = () => { throw new Error("locked"); };
    vault().tidy(["token"], hourAgo);
    hook = undefined; items.clear();
    vault().tidy(["token"], hourAgo);
    expect(sealed().sort()).toEqual([left, used].sort());
    items = kept;
    vault().tidy(["token"], hourAgo);
    expect([sealed(), files().length, vault().get("token")]).toEqual([[used], 2, OLD]);
  });
});

describe("two at once", () => {
  it.each(["find", "add"])("keeps one of two saves, whole, when they meet at %s", (command) => {
    for (const done of [false, true]) for (const [first, second] of [[OLD, NEW], [OLD, "new"], ["old", NEW]] as const) {
      rmSync(workspace, { recursive: true, force: true }); items.clear();
      vault().set("token", "before ".repeat(500));
      once(command, done, () => vault().set("token", second));
      let failed = false;
      try { vault().set("token", first); } catch { failed = true; }
      // The one that lost says so.
      expect(vault().get("token")).toBe(failed ? second : first);
      vault().tidy(["token"], LATER);
      expect(vault().get("token")).toBe(failed ? second : first);
      expect(sealed().length).toBeLessThanOrEqual(1);
    }
  });

  it("saves or says that it did not when a removal comes in between, and leaves nothing that tidy cannot find", () => {
    for (const command of ["find", "add"]) for (const done of [false, true]) for (const value of [NEW, "new"]) {
      vault().set("token", OLD);
      once(command, done, () => vault().delete("token"));
      let failed = false;
      try { vault().set("token", value); } catch { failed = true; }
      expect(vault().get("token")).toBe(failed ? undefined : value);
      vault().tidy([], LATER);
      expect([files(), items.size]).toEqual([[], 0]);
    }
  });

  it("reads the new one when the old one is replaced in the middle of reading, and does not tidy what was just saved again", () => {
    vault().set("token", OLD);
    once("find", true, () => vault().set("token", NEW));
    expect(vault().get("token")).toBe(NEW);
    const old = new KeychainVault(workspace, FOLDER, run, () => 1), hourAgo = new Date(Date.now() - 60 * 60_000);
    for (const value of [NEW, "new"]) for (const gone of ["tidy", "delete"]) {
      for (const name of ["a", "b"]) old.set(name, OLD);
      once("delete", true, () => { for (const name of ["a", "b"]) vault().set(name, value); });
      if (gone === "tidy") vault().tidy(["token"], hourAgo); else vault().delete("a");
      expect([vault().get("a"), vault().get("b")]).toEqual([value, value]);
      expect(files(".json")).toHaveLength(3);
    }
  });
});

describe("an encrypted file that is not the right one", () => {
  it("is refused when two were swapped, also between versions of the same item", () => {
    vault().set("a", OLD); vault().set("b", NEW);
    const [a, b] = [sealed("a")[0]!, sealed("b")[0]!].map((name) => join(folder(), name));
    renameSync(a!, a + "x"); renameSync(b!, a!); renameSync(a + "x", b!);
    for (const name of ["a", "b"]) expect(() => vault().get(name)).toThrow("not one that Solum saved");
    // Also with the right key, which opens it only under its own name.
    vault().set("a", OLD);
    const file = join(folder(), sealed("a").find((name) => items.get(account("a"))!.includes(name.split(".")[1]!))!), other = "f".repeat(16);
    renameSync(file, join(folder(), `${account("a")}.${other}.sealed`));
    items.set(account("a"), items.get(account("a"))!.replace(/^v3:[0-9a-f]+/, "v3:" + other));
    expect(() => vault().get("a")).toThrow("not one that Solum saved");
    items.set(account("a"), `v3:../../../${other}:${randomBytes(32).toString("base64")}`);
    expect(() => vault().get("a")).toThrow("not one that Solum saved");
  });

  it("is refused when it is too long, without reading it", () => {
    vault().set("token", "x".repeat(256 * 1024));
    expect(vault().get("token")).toHaveLength(256 * 1024);
    const name = sealed()[0]!, version = name.split(".")[1]!, key = Buffer.from(items.get(account("token"))!.split(":")[2]!, "base64"), nonce = randomBytes(12);
    // Everything else about this one is right.
    const cipher = createCipheriv("aes-256-gcm", key, nonce).setAAD(Buffer.from(`${account("token")}.${version}`));
    const long = Buffer.concat([nonce, cipher.update("x".repeat(256 * 1024 + 1)), cipher.final(), cipher.getAuthTag()]);
    writeFileSync(join(folder(), name), long);
    const entry = readFileSync(join(folder(), files(".json")[0]!)).length;
    for (const size of [long.length, 1024 ** 3]) {
      truncateSync(join(folder(), name), size);
      steps.read = 0;
      expect(() => vault().get("token")).toThrow("not one that Solum saved");
      expect(steps.read).toBe(entry);
    }
  });
});
