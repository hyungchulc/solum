import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { McpServers } from "../adapters/mcpServers.js";
import { ConnectorStore } from "../connectors/connectorStore.js";
import { CONNECTOR_CREDENTIALS_FOLDER, GoogleConnection, GoogleLocked } from "../connectors/google.js";
import { OneDb } from "../db/oneDb.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { ApiKeys } from "../models/apiKeys.js";
import { API_BILLING_TERMS } from "../models/apiVendors.js";
import { Notices } from "../notices.js";
import { textOf } from "../texts.js";
import { Credentials } from "./credentials.js";
import { KeychainVault, type SecurityRun } from "./keychain.js";
import { askProgram, passwordGate, PasswordsLocked } from "./passwordGate.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

let dir: string, asked: string[], items: Map<string, string>, does: (command: string) => number | Promise<number>;
const LOCKED = 36;
/** `security`, with what is in the keychain in `items`. `does` gives the exit code, and 0 when it does what it is told. */
const run: SecurityRun = async (args, input = "") => {
  if (args[0] === "default-keychain") return { status: 0, stdout: '"/synthetic/keychain-db"', stderr: "" };
  const command = args[0] === "-i" ? "add" : args[0]!.split("-")[0]!, name = args[args.indexOf("-a") + 1]!;
  asked.push(command);
  const status = await does(command);
  if (status) return { status, stdout: "", stderr: "" };
  if (command === "find") return items.has(name) ? { status: 0, stdout: items.get(name)! + "\n", stderr: "" } : { status: 44, stdout: "", stderr: "" };
  if (command === "delete") return { status: items.delete(name) ? 0 : 44, stdout: "", stderr: "" };
  const [, account, hex] = /-a "([^"]+)" -X ([0-9a-f]+) /.exec(input)!;
  items.set(account!, Buffer.from(hex!, "hex").toString());
  return { status: 0, stdout: "", stderr: "" };
};
const passwords = (folder = "credentials", how = run) => new Credentials(dir, folder, new KeychainVault(dir, folder, how));
const gate = () => passwordGate(dir);
/** Gives a store with a keychain to what makes its own, as it would have it on a Mac. */
const onAMac = <T extends object>(owner: T, folder: string): T => Object.assign(owner, { credentials: passwords(folder) });
/** An answer that comes only when the test says so. */
function late() {
  let answer!: (status: number) => void;
  const status = new Promise<number>((resolve) => { answer = resolve; });
  return { answer, status };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-gate-"));
  asked = []; items = new Map(); does = () => 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
});
// Windows lets go of a program that was ended only a moment later.
afterEach(() => { vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

describe("a program that keeps passwords", () => {
  /** Writes down each start, and then does what the test wants. */
  const standIn = (body: string) => {
    const path = join(dir, "security");
    writeFileSync(path, `#!${process.execPath}\nrequire("node:fs").appendFileSync(${JSON.stringify(join(dir, "starts"))}, "x");\n${body}`);
    return runnable(path);
  };
  const starts = () => (existsSync(join(dir, "starts")) ? readFileSync(join(dir, "starts"), "utf8").length : 0);

  it("is started once for ten readers, and everything else goes on meanwhile", async () => {
    const program = standIn(`setTimeout(() => console.log("v1:made up"), 400);`);
    const real: SecurityRun = (args, input) => (args[0] === "default-keychain" ? run(args) : askProgram(program, args, input, "It could not be reached."));
    let turns = 0;
    const timer = setInterval(() => { turns++; }, 10);
    // Also where each reader has made its own way to the passwords, as each request with a key for a model does.
    expect(await Promise.all(Array.from({ length: 10 }, () => passwords("credentials", real).get("token")))).toEqual(Array(10).fill("made up"));
    clearInterval(timer);
    expect(starts()).toBe(1);
    expect(turns).toBeGreaterThan(10);
    // It is not kept. Who needs it later asks again.
    await passwords("credentials", real).get("token");
    expect(starts()).toBe(2);
  });

  it("is ended after its time, also when it does not want to end, and nobody else starts it then", async () => {
    const program = standIn(`process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);`);
    const real: SecurityRun = (args, input) => (args[0] === "default-keychain" ? run(args) : askProgram(program, args, input, "It could not be reached.", 700));
    const all = await Promise.allSettled([...["a", "a", "b", "c"].map((name) => passwords("credentials", real).get(name)), passwords("credentials", real).add("d", "new")]);
    expect(all.map((one) => one.status === "rejected" && one.reason instanceof PasswordsLocked)).toEqual(Array(5).fill(true));
    expect(starts()).toBe(1);
  });

  it("says with its exit code and its output how it went", async () => {
    const ask = (body: string, input?: string) => askProgram(standIn(body), ["one"], input, "It could not be reached.");
    expect(await ask(`process.stdin.on("data", (part) => { console.log(process.argv[2] + part); });`, " two")).toMatchObject({ status: 0, stdout: "one two\n" });
    // It ends before it has read what it was given.
    expect(await ask(`console.error("no"); process.exit(44);`, "x".repeat(200_000))).toEqual({ status: 44, stdout: "", stderr: "no\n" });
    // Windows has no signals, so there it is only an exit code.
    if (process.platform !== "win32") await expect(ask(`process.kill(process.pid, "SIGKILL");`)).rejects.toThrow("It could not be reached.");
    await expect(askProgram(join(dir, "none"), [], undefined, "It could not be reached.")).rejects.toThrow("It could not be reached.");
  });
});

/** The keychain and its rules for a folder are only on a Mac. What stands behind it on Windows is in windowsCredentialManager.test.ts. */
const withKeychain = process.platform !== "win32";

describe.runIf(withKeychain)("a keychain that does not answer", () => {
  it.each([[29, "it would have to ask"], [36, "it may not ask"], [51, "the password was wrong"], [128, "the person said no"], [77, "nobody knows the code"]])("is asked no more after exit code %i (%s), until the person wants that", async (status) => {
    await passwords().add("token", "made up");
    asked = []; does = () => status;
    const error = await passwords().get("token").catch((problem: Error) => problem);
    expect([error, textOf(error)?.key]).toEqual([expect.any(PasswordsLocked), expect.stringContaining("the keychain is locked")]);
    for (const use of [() => passwords().get("token"), () => passwords("credentials-mcp").get("other"), () => passwords().add("new", "x"), () => passwords().delete("token")]) await expect(use).rejects.toThrow(PasswordsLocked);
    expect(asked).toEqual(["find"]);
    const { id } = gate().trouble()!;
    expect([await gate().tryAgain(), gate().trouble()]).toEqual([false, expect.objectContaining({ id, asking: false })]);
    expect(asked).toEqual(["find", "find"]);
    does = () => 0;
    expect([await gate().tryAgain(), gate().trouble(), await passwords().get("token")]).toEqual([true, undefined, "made up"]);
  });

  it("is told apart from one that has no such password, and from an item that is in a keychain that is away", async () => {
    expect(await passwords().get("never")).toBeUndefined();
    does = () => 50;
    await expect(passwords().get("token")).rejects.toThrow("the keychain that it is in is not there");
    does = () => 0;
    expect([gate().trouble(), await passwords().get("never")]).toEqual([undefined, undefined]);
  });

  it("is asked one thing at a time, and is trouble only when it takes long", async () => {
    const question = late();
    does = () => question.status;
    const all = ["a", "b"].map((name) => passwords().get(name));
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    const now = Date.now();
    expect([gate().trouble(now), gate().trouble(now + 5_000)]).toEqual([undefined, expect.objectContaining({ asking: true })]);
    const { id } = gate().trouble(now + 5_000)!;
    // The question that was there from the beginning is the one that is told, also when it ends with a no.
    question.answer(LOCKED);
    await expect(Promise.all(all)).rejects.toThrow(PasswordsLocked);
    await expect(all[1]).rejects.toThrow(PasswordsLocked);
    expect([asked.length, gate().trouble()]).toEqual([1, expect.objectContaining({ id, asking: false })]);
  });

  it("lets a reader go who does not want to wait, and nobody else", async () => {
    await passwords().add("token", "made up");
    const question = late(), stop = new AbortController();
    does = () => question.status;
    const gone = passwords().get("token", stop.signal), stays = passwords().get("token");
    stop.abort(new Error("switched off"));
    await expect(gone).rejects.toThrow("switched off");
    question.answer(0);
    expect(await stays).toBe("made up");
  });

  it("gives who reads after a change what was saved last", async () => {
    await passwords().add("token", "old");
    const question = late();
    does = (command) => (command === "find" ? question.status : 0);
    const before = passwords().get("token"), change = passwords().add("token", "new"), after = passwords().get("token");
    question.answer(0);
    expect([await before, await change, await after]).toEqual(["old", undefined, "new"]);
  });

  it("loses what was to be forgotten as soon as it answers, and keeps nobody from going on without a password", async () => {
    await passwords().add("token", "made up");
    does = () => LOCKED;
    await passwords().forget("token");
    await passwords().removeUnused([]);
    expect(items.size).toBe(1);
    does = () => 0;
    await gate().tryAgain();
    await vi.waitFor(() => expect(items.size).toBe(0));
  });

  it("does not keep Solum from stopping, and gets what is on its way to it", async () => {
    const program = join(dir, "never"), slow = late();
    does = (command) => (command === "add" ? slow.status : 0);
    const saving = passwords().add("token", "made up");
    setTimeout(() => slow.answer(0), 50);
    await gate().stop();
    await saving;
    expect(items.size).toBe(1);
    writeFileSync(program, `#!${process.execPath}\nsetInterval(() => {}, 1000);`); chmodSync(program, 0o700);
    const never: SecurityRun = (args, input) => (args[0] === "default-keychain" ? run(args) : askProgram(program, args, input, "Away.")), ask = () => passwords("credentials", never).get("token").catch((error: Error) => error);
    const waiting = ask(), began = performance.now();
    await gate().stop(100);
    // Also one that comes only now, from something that is still at work.
    expect([await waiting, await ask()]).toEqual([expect.any(PasswordsLocked), expect.any(PasswordsLocked)]);
    expect(performance.now() - began).toBeLessThan(2_000);
  });
});

describe.runIf(withKeychain)("whether a password is saved", () => {
  it("is known without a question, also after a restart and for one from before the keychain, and is put right by an answer", async () => {
    await passwords().add("token", "made up");
    mkdirSync(join(dir, "credentials-old")); writeFileSync(join(dir, "credentials-old", "early"), "made up");
    asked = [];
    // As after a restart, when nothing is known but what is on the disk.
    gate().known.clear();
    expect([passwords().saved("token"), passwords().saved("other"), passwords("credentials-old").saved("early"), passwords("credentials-mcp").saved("token")]).toEqual([true, false, true, false]);
    expect(asked).toEqual([]);
    // The list came along to another computer, and the keychain did not.
    items.clear();
    expect([await passwords().get("token"), passwords().saved("token")]).toEqual([undefined, false]);
    await passwords().add("token", "again");
    expect(passwords().saved("token")).toBe(true);
    await passwords().delete("token");
    expect(passwords().saved("token")).toBe(false);
  });
});

describe("what needs a password", () => {
  let db: OneDb;
  beforeEach(() => { db = new OneDb({ workspaceDir: dir }); });
  afterEach(() => db.close());

  it("has one notice for all of it, which goes away when the keychain answers", async () => {
    const list = async () => (await new Notices(db, new MemoryHub(dir)).list()).notices.filter(({ kind }) => kind === "passwords_locked");
    expect(await list()).toEqual([]);
    does = () => LOCKED;
    for (const folder of ["credentials", "credentials-mcp", "credentials-models"]) await passwords(folder).get("token").catch(() => {});
    expect(await list()).toEqual([{ id: expect.stringMatching(/^passwords:/), kind: "passwords_locked", at: expect.any(String), seen: false, ...(!withKeychain && { windows: true }) }]);
    does = () => 0;
    await gate().tryAgain();
    expect(await list()).toEqual([]);
  });

  it.runIf(withKeychain)("keeps Google connected, asks nothing for a look at it, and can go on afterwards", async () => {
    const credentials = passwords(CONNECTOR_CREDENTIALS_FOLDER), store = new ConnectorStore(db), scope = "https://www.googleapis.com/auth/gmail.readonly", google = () => new GoogleConnection(db, credentials);
    store.markConfigured("google"); store.markServiceRequested("google", "gmail");
    store.markAuthenticated("google", { serviceId: "gmail", scopes: [scope], capabilities: ["read"], account: "owner@example.com" });
    await credentials.add("google-client", JSON.stringify({ clientId: "made-up" }));
    await credentials.add("google-account-subject", "1000");
    await credentials.add("google-tokens", JSON.stringify({ subject: "1000", access: "made-up-access", scopes: [scope], expiresAt: Date.now() + 3_600_000 }));
    asked = []; does = () => LOCKED;
    const one = google(), looks = () => [one.accountEvidence(), one.currentAccount()?.state, one.currentService("gmail")?.state, one.clientState().configured];
    const good = [{ bound: true, scopes: [scope], needsReview: false }, "authenticated", "authenticated", true];
    expect([looks(), asked]).toEqual([good, []]);
    for (const use of [() => one.accessToken(), () => one.look(), () => one.beginSignIn({ serviceId: "gmail" }), () => one.disconnect(), () => one.saveClient({ clientId: "other" })]) await expect(use).rejects.toThrow(GoogleLocked);
    expect([looks(), asked, store.account("google")?.state]).toEqual([good, ["find"], "authenticated"]);
    does = () => 0;
    await gate().tryAgain();
    expect(await one.accessToken()).toBe("made-up-access");
    // Now that it was read, an answer without the token counts for more than what the database says.
    items.clear();
    await one.look();
    expect([one.accountEvidence(), one.currentAccount()?.state]).toEqual([{ bound: false, scopes: [], needsReview: false }, "needs_reauth"]);
  });

  it.runIf(withKeychain)("keeps a key for a model and a server with a secret, says why they wait, and still lets the person remove them", async () => {
    const keys = onAMac(new ApiKeys(db), "credentials-models"), servers = onAMac(new McpServers(db), "credentials-mcp");
    await keys.save("openai-api", "sk-proj-Made0Up1Key2For3Tests", API_BILLING_TERMS);
    db.sqlite.prepare("UPDATE model_api_keys SET models = ?, chosen = ?").run(JSON.stringify([{ id: "m", name: "M" }]), '["m"]');
    const { id } = await servers.add({ name: "Notes", url: "http://127.0.0.1:1/mcp", secrets: { "X-Key": "made-up-secret" }, keep: true }), before = servers.get(id);
    asked = []; does = () => LOCKED;
    await expect(keys.ask("openai-api/m", { prompt: "Hello" } as never)).rejects.toMatchObject({ message: expect.stringContaining("the keychain is locked"), unsent: true });
    await expect(servers.refresh(id)).rejects.toThrow("the keychain is locked");
    expect([servers.get(id), keys.list().find(({ slot }) => slot === "openai-api")?.hasKey, asked]).toEqual([before, true, ["find"]]);
    expect([await servers.remove(id), await keys.remove("openai-api"), servers.list(), keys.models()]).toEqual([true, true, [], []]);
    expect([items.size, asked]).toEqual([2, ["find"]]);
    does = () => 0;
    await gate().tryAgain();
    await vi.waitFor(() => expect(items.size).toBe(0));
  });

  it.runIf(withKeychain)("does not use a key that was removed while the keychain was asked for it", async () => {
    const keys = onAMac(new ApiKeys(db), "credentials-models"), question = late();
    await keys.save("openai-api", "sk-proj-Made0Up1Key2For3Tests", API_BILLING_TERMS);
    db.sqlite.prepare("UPDATE model_api_keys SET models = ?, chosen = ?").run(JSON.stringify([{ id: "m", name: "M" }]), '["m"]');
    does = (command) => (command === "find" ? question.status : 0);
    const answer = keys.ask("openai-api/m", { prompt: "Hello" } as never).catch((error: Error) => error), removed = keys.remove("openai-api");
    question.answer(0);
    expect(await answer).toMatchObject({ kind: "stopped", message: expect.stringContaining("was changed or removed") });
    expect(await removed).toBe(true);
  });
});
