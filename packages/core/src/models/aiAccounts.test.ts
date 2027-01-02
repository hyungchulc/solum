import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { taskRoutingEnvironmentOf } from "../db/taskRoutingEnvironment.js";
import { updateSettings } from "../settings/settings.js";
import { AiInstaller } from "../onboarding/install.js";
import { ACCOUNT_PROGRAMS, accountIn, withoutAccount, type AccountProgram } from "./accountIds.js";
import { accountById, accountHome, accountInUse, accounts, addAccount, atAccount, chooseAccount, chosenAccount, modelLabel, removeAccount, renameAccount, seeAccount, tidyAccounts, withAccounts, type AiAccount } from "./aiAccounts.js";
import { installPrograms } from "./aiAccounts.testPrograms.js";
import { accountStatus, signOutAccount } from "./accountStatus.js";
import { isCliPermissionCli } from "./cliPermissions.js";
import { CliPermissionStore } from "./cliPermissionStore.js";
import { mayAct } from "./cliStart.js";
import { LimitChecks } from "./limitChecks.js";
import { LimitLog } from "./limits.js";
import { lookAtLimits } from "./limitWatch.js";
import { ledgerOf } from "./namedChoices.js";
import { askModel, checkSignIn, detectAvailableModels, placeOf } from "./providers.js";
import { refreshQuotaStatus } from "./quotaStatus.js";
import { answerChat, programRooms, quotaOrder, reachOf, staysWithin, type ChatRequest } from "./routing.js";
import { SentLog } from "./sentLog.js";
import { UsageLog } from "./usage.js";
import { STEPS, type StepCall } from "../scheduler/steps.js";
import { taskWorkerProvider } from "../scheduler/taskWorkerRoute.js";

let base: string, bin: string, home: string, store: string, db: OneDb;
const starts = (program?: string) => (existsSync(join(bin, "starts.jsonl")) ? readFileSync(join(bin, "starts.jsonl"), "utf8").trim().split("\n") : [])
  .map((line) => JSON.parse(line) as { program: string; args: string[]; home: string; env: string[] }).filter((start) => !program || start.program === program);
const messages = (program: string) => starts(program).filter(({ args }) => args.includes("-p") && !args.includes("--input-format") || args.includes("exec"));
const signedIn = (folder: string, who: object) => { mkdirSync(folder, { recursive: true }); writeFileSync(join(folder, "who.json"), JSON.stringify(who)); };
const flag = (name: string, on = true) => on ? writeFileSync(join(bin, name), "") : rmSync(join(bin, name));
const add = (program: AccountProgram, name: string, who?: object): AiAccount => { const made = addAccount(program, name); if (who) signedIn(accountHome(made.id)!, who); return made; };
const chat = (modelId: string, more: Partial<ChatRequest> = {}) => answerChat(db, { message: "What is new?", modelId, contextSnippets: [], recordStats: { total: 0, tasks: 0, projects: 0, events: 0 }, ...more });
const order = (...ids: string[]) => updateSettings(db, { models: { providerPriority: ids } });

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "solum-accounts-"));
  bin = join(base, "bin"); home = join(base, "home"); store = join(base, "accounts");
  installPrograms(bin);
  vi.stubEnv("PATH", bin); vi.stubEnv("HOME", home); vi.stubEnv("USERPROFILE", home); vi.stubEnv("SOLUM_AI_ACCOUNTS_DIR", store); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
  for (const name of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "ANTHROPIC_API_KEY", "OPENAI_API_KEY"]) vi.stubEnv(name, undefined);
  signedIn(join(home, ".claude"), { email: "me@example.com" });
  signedIn(join(home, ".codex"), { email: "me@example.com" });
  db = new OneDb({ workspaceDir: join(base, "workspace") });
});
afterEach(() => { vi.unstubAllEnvs(); db.close(); rmSync(base, { recursive: true, force: true, maxRetries: 10 }); });

describe("a user with one account", () => {
  it("has everything as before: the same ids, the same arguments, and no folder is given", async () => {
    expect([atAccount("claude"), atAccount("codex/gpt-9"), ledgerOf("claude/opus")]).toEqual(["claude", "codex/gpt-9", "claude"]);
    const found = await detectAvailableModels();
    expect(withAccounts(found)).toEqual(found);
    vi.stubEnv("ANTHROPIC_API_KEY", "their-own");
    expect(await chat("claude")).toMatchObject({ reply: "From me@example.com", modelUsed: "claude" });
    expect(await chat("codex")).toMatchObject({ reply: "From me@example.com", modelUsed: "codex" });
    const [claude] = messages("claude"), [codex] = messages("codex");
    expect(claude).toMatchObject({ home: join(home, ".claude"), env: expect.arrayContaining(["ANTHROPIC_API_KEY"]) });
    expect(claude!.env).not.toContain("CLAUDE_CONFIG_DIR");
    expect(codex!.args.join(" ")).not.toContain("cli_auth_credentials_store");
    expect(starts().filter(({ args }) => args.includes("status"))).toEqual([]);
    expect(new UsageLog(db).list()[0]!.reason).toBe("Chosen by you.");
    expect(existsSync(store)).toBe(false);
  });
});

describe("the accounts of this computer", () => {
  it("are private folders with a name of the user, and nothing of a login is in what Solum writes", () => {
    const work = add("claude", "  Work\n account ");
    expect(work).toMatchObject({ program: "claude", name: "Work account" });
    if (process.platform !== "win32") for (const path of [store, join(accountHome(work.id)!, ".."), accountHome(work.id)!]) expect(statSync(path).mode & 0o777).toBe(0o700);
    expect(accounts("codex")).toEqual([]);
    expect(renameAccount(work.id, "Job").name).toBe("Job");
    expect(accountById(work.id)).toMatchObject({ id: work.id, name: "Job" });
    for (const bad of ["", "   ", "x".repeat(41)]) expect(() => addAccount("claude", bad)).toThrow("at most 40 characters");
    expect(() => addAccount("claude", "job")).toThrow("has this name already");
    expect(addAccount("codex", "Job").program).toBe("codex");
    expect(() => chooseAccount("claude@00000000")).toThrow("not here any more");
    expect(() => chooseAccount("claude@../../x")).toThrow("not here any more");
  });
  it("have ids that keep the model behind them", () => {
    expect(accountIn("claude@1a2b3c4d/opus")).toEqual({ program: "claude", account: "1a2b3c4d", model: "/opus" });
    expect([withoutAccount("codex@1a2b3c4d/gpt-9/fast"), withoutAccount("claude@login"), withoutAccount("agy@1a2b3c4d")]).toEqual(["codex/gpt-9/fast", "claude", "agy@1a2b3c4d"]);
  });
  it("are told by the name of the program, never by its id", () => {
    const work = add("claude", "Work");
    expect(["claude@login", work.id, `${work.id}/opus`, "codex/gpt-9/fast", "agy", "cursor-agent", "openai-api@1a2b3c4d/gpt-9", "ollama/qwen3:8b", "another"].map(modelLabel)).toEqual(
      ["Claude Code", "Claude Code (Work)", "Claude Code · opus (Work)", "Codex · gpt-9 · fast", "Antigravity CLI", "Grok Build", "OpenAI API · gpt-9", "qwen3:8b (Ollama)", "another"]);
  });
});

describe("who answers", () => {
  it("is the chosen account from the next start on, in its own folder and without any other login in its environment", async () => {
    const work = add("claude", "Work", { email: "work@example.com" });
    for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "AWS_BEARER_TOKEN_BEDROCK", "ANTHROPIC_PROFILE"]) vi.stubEnv(name, "another");
    vi.stubEnv("CLAUDE_CODE_CLIENT_CERT", "/company.pem");
    expect((await chat("claude")).reply).toBe("From me@example.com");
    chooseAccount(work.id);
    const answer = await chat("claude");
    expect(answer).toMatchObject({ reply: "From work@example.com", modelUsed: work.id });
    expect(answer.routing!.reason).toContain("Account: Claude Code (Work).");
    const last = messages("claude").at(-1)!;
    expect(last.home).toBe(accountHome(work.id));
    expect(last.env.filter((name) => !/^CLAUDE_CODE_(MAX_RETRIES|SKIP_PROMPT_HISTORY|DISABLE_AUTO_MEMORY)$/.test(name))).toEqual(["ANTHROPIC_CONFIG_DIR", "CLAUDE_CODE_CLIENT_CERT", "CLAUDE_CONFIG_DIR"]);
    chooseAccount("claude@login");
    expect(await chat("claude")).toMatchObject({ reply: "From me@example.com", modelUsed: "claude" });
  });
  it("is told to Codex with its folder and the store that is a file in it, for each start", async () => {
    const work = add("codex", "Work", { email: "work@example.com" });
    chooseAccount(work.id);
    vi.stubEnv("OPENAI_API_KEY", "another"); vi.stubEnv("CODEX_ACCESS_TOKEN", "another");
    expect(await chat("codex")).toMatchObject({ reply: "From work@example.com", modelUsed: work.id });
    for (const start of starts("codex")) {
      expect(start).toMatchObject({ home: accountHome(work.id), env: ["CODEX_HOME"] });
      expect(start.args.join(" ")).toContain('-c cli_auth_credentials_store="file"');
    }
  });
  it("can be one certain account, with a model behind it, and each account of Codex has its own list of models", async () => {
    const work = add("claude", "Work", { email: "work@example.com" });
    expect((await chat(`${work.id}/opus`)).reply).toBe("From work@example.com");
    expect(messages("claude").at(-1)!.args.join(" ")).toContain("--model opus");
    const team = add("codex", "Team", { email: "team@example.com" }), list = (slug: string) => JSON.stringify({ models: [{ slug, visibility: "list" }] });
    writeFileSync(join(home, ".codex", "models_cache.json"), list("gpt-mine")); writeFileSync(join(accountHome(team.id)!, "models_cache.json"), list("gpt-team"));
    expect((await chat("codex/gpt-mine")).reply).toBe("From me@example.com");
    chooseAccount(team.id);
    await expect(chat("codex/gpt-mine")).rejects.toMatchObject({ message: expect.stringContaining("no longer available"), unsent: true });
    expect(await chat("codex/gpt-team")).toMatchObject({ reply: "From team@example.com", modelUsed: `${team.id}/gpt-team` });
    expect((await chat("codex@login/gpt-mine")).reply).toBe("From me@example.com");
  });
  it("is nobody when the choice cannot be read or its account is gone, and never quietly another one", async () => {
    const work = add("claude", "Work", { email: "work@example.com" });
    chooseAccount(work.id);
    writeFileSync(join(store, "answers-claude.json"), "{broken");
    expect(chosenAccount("claude")).toBeUndefined();
    await expect(chat("claude")).rejects.toMatchObject({ message: expect.stringContaining("not on this computer any more"), unsent: true });
    chooseAccount(work.id);
    rmSync(join(store, work.id.replace("@", "-")), { recursive: true });
    await expect(chat("claude")).rejects.toMatchObject({ message: expect.stringContaining("not on this computer any more"), unsent: true });
    expect(messages("claude")).toEqual([]);
    order("claude", "codex");
    expect(await chat("quota")).toMatchObject({ reply: "From me@example.com", modelUsed: "codex" });
  });
  it("sends nothing when another account was chosen while the message was on its way", async () => {
    const work = add("claude", "Work", { email: "work@example.com" });
    await expect(answerChat(db, { message: "Hi", modelId: "claude", contextSnippets: [], recordStats: { total: 0, tasks: 0, projects: 0, events: 0 } }, { check: () => chooseAccount(work.id) }))
      .rejects.toMatchObject({ message: expect.stringContaining("Another account was chosen for claude just now"), unsent: true });
    expect(messages("claude")).toEqual([]);
    // One that waits is for exactly the account that it was written for.
    const written = await reachOf(db, "claude", "Hi");
    chooseAccount("claude@login");
    expect(staysWithin(await reachOf(db, "claude", "Hi"), written)).toBe(false);
  });
});

describe("an account that is not certain to be apart", () => {
  it("is not used: a version that does not name its folder, one that names another, and a sign-in that is kept elsewhere", async () => {
    const work = add("claude", "Work", { email: "work@example.com" });
    flag("old-claude");
    await expect(chat(work.id)).rejects.toMatchObject({ message: expect.stringContaining("cannot be sure that your accounts stay apart"), unsent: true });
    expect(await accountStatus(work.id)).toMatchObject({ signedIn: true, problem: { params: { product: "Claude Code" } } });
    flag("old-claude", false);
    signedIn(accountHome(work.id)!, { email: "work@example.com", method: "third_party" });
    await expect(chat(work.id)).rejects.toMatchObject({ message: expect.stringContaining("does not keep for each folder"), unsent: true });
    expect(messages("claude")).toEqual([]);
    // Nothing of that is asked of the login of this computer.
    flag("old-claude");
    expect((await chat("claude")).reply).toBe("From me@example.com");
  });
  it("is asked again after five minutes, after a failure and after an update, and not for each message", async () => {
    const work = add("claude", "Work", { email: "work@example.com" }), asked = () => starts("claude").filter(({ args }) => args.join(" ") === "auth status").length;
    await chat(work.id); await chat(work.id);
    expect(asked()).toBe(1);
    installPrograms(bin);
    await chat(work.id);
    expect(asked()).toBe(2);
    rmSync(join(accountHome(work.id)!, "who.json"));
    await expect(chat(work.id)).rejects.toThrow("Not logged in");
    await expect(chat(work.id)).rejects.toMatchObject({ message: expect.stringContaining("Nobody is signed in to the account “Work”"), unsent: true });
    expect(await checkSignIn(work.id)).toMatchObject({ signedIn: false });
  });
  it("is told when it is the same one as another", async () => {
    const work = add("claude", "Work", { email: "me@example.com" });
    await accountStatus("claude@login");
    expect(await accountStatus(work.id)).toMatchObject({ signedIn: true, who: { email: "me@example.com", plan: "max" }, same: "claude" });
    signedIn(accountHome(work.id)!, { email: "me@example.com", org: "the-company", organization: "Company" });
    const now = await accountStatus(work.id);
    expect(now).toMatchObject({ who: { organization: "Company" } });
    expect(now.same).toBeUndefined();
    for (const name of readdirSync(store).filter((name) => name.startsWith("seen"))) expect(readFileSync(join(store, name), "utf8")).not.toMatch(/example|company/i);
  });
});

describe("Quota and limits", () => {
  it("goes on to another account only when the user has put it into the order, and asks no account twice", async () => {
    const work = add("claude", "Work", { email: "work@example.com" });
    signedIn(join(home, ".claude"), { email: "me@example.com", used: 100 });
    order("claude", "codex");
    expect((await chat("quota")).modelUsed).toBe("codex");
    expect(messages("claude").map((start) => start.home)).toEqual([join(home, ".claude")]);
    order("claude", work.id, "codex");
    expect(await chat("quota")).toMatchObject({ reply: "From work@example.com", modelUsed: work.id, routing: { skipped: [] } });
    expect(messages("claude").map((start) => start.home)).toEqual([join(home, ".claude"), accountHome(work.id)]);
    // The login of this computer keeps its place when another one is chosen, by its own name.
    chooseAccount(work.id);
    order("claude", work.id, "claude@login");
    expect((await reachOf(db, "quota", "Hi")).to.map(({ model }) => model)).toEqual([work.id]);
    signedIn(join(home, ".claude"), { email: "me@example.com" });
    db.sqlite.exec("DELETE FROM model_limits; DELETE FROM model_usage");
    expect((await reachOf(db, "quota", "Hi")).to).toEqual([{ model: work.id, place: { at: "provider", name: "Claude Code (Work)" } }, { model: "claude@login", place: { at: "provider", name: "Claude Code" } }]);
  });
  it("counts usage, limits, reserves and the sent log for each account", async () => {
    const work = add("claude", "Work", { email: "work@example.com", used: 40 });
    signedIn(join(home, ".claude"), { email: "me@example.com", used: 90 });
    await chat("claude"); await chat(work.id);
    chooseAccount(work.id);
    await chat("claude"); await chat("claude@login");
    expect(new LimitLog(db).list().map(({ model, usedPct }) => [model, usedPct])).toEqual([["claude", 90], [work.id, 40]]);
    expect(new UsageLog(db).totals(new Date(0)).map(({ model, calls }) => [model, calls])).toEqual([["claude", 2], [work.id, 2]]);
    expect(new SentLog(db).list().entries.map(({ name, place }) => [name, place])).toEqual([
      ["claude@login", { at: "provider", name: "Claude Code" }], [work.id, { at: "provider", name: "Claude Code (Work)" }], [work.id, { at: "provider", name: "Claude Code (Work)" }], ["claude", { at: "provider", name: "Claude Code" }]]);
    order("claude", "claude@login");
    updateSettings(db, { models: { reserves: { claude: 20 }, tokenLimits: { claude: 1 } } });
    expect(quotaOrder(db, ["claude"]).map(({ model, reserve }) => [model, reserve])).toEqual([[work.id, 10], ["claude", 20]]);
    // The limit of the user for one account does not hold for the other.
    expect(await chat("quota")).toMatchObject({ modelUsed: work.id });
    order("claude@login");
    await expect(chat("quota")).rejects.toThrow("Your limit of 1 tokens");
  });
  it("forgets what was reported once somebody else is signed in, or nobody", async () => {
    signedIn(join(home, ".claude"), { email: "me@example.com", used: 100 });
    order("claude");
    await refreshQuotaStatus();
    await expect(chat("quota")).rejects.toThrow("weekly limit is used up");
    await refreshQuotaStatus();
    expect(new LimitLog(db).list()).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    signedIn(join(home, ".claude"), { email: "new@example.com" });
    const [status] = (await refreshQuotaStatus(undefined, { only: ["claude"] }));
    expect(status).toMatchObject({ signedIn: true, since: expect.any(String) });
    expect(new LimitLog(db).list()).toEqual([]);
    expect((await chat("quota")).reply).toBe("From new@example.com");
    await new Promise((resolve) => setTimeout(resolve, 5));
    rmSync(join(home, ".claude", "who.json"));
    await refreshQuotaStatus();
    expect(new LimitLog(db).list()).toEqual([]);
  });
  it("asks each account of Codex for its own quota, and drops numbers when the account changes in between", async () => {
    const work = add("codex", "Work", { email: "work@example.com", used: 70 }), read = async () => new Map((await refreshQuotaStatus()).map(({ model, readings, signedIn }) => [model, [signedIn, readings.map(({ model, usedPct }) => [model, usedPct])]]));
    let all = await read();
    expect([all.get("codex"), all.get(work.id)]).toEqual([[true, [["codex", 5]]], [true, [[work.id, 70]]]]);
    flag("codex-swap");
    all = await read();
    expect([all.get("codex"), all.get(work.id)]).toEqual([[true, []], [true, []]]);
    flag("codex-swap", false); flag("old-codex");
    expect((await read()).get("codex")).toEqual([true, [["codex", 5]]]);
    expect(JSON.stringify(await refreshQuotaStatus())).not.toContain("example.com");
  });
  it("asks each account of Claude for its own usage in its own folder, and drops numbers when the account changes in between", async () => {
    const work = add("claude", "Work", { email: "work@example.com", used: 70 }), read = async () => (await refreshQuotaStatus()).filter(({ model }) => model.startsWith("claude"));
    vi.stubEnv("ANTHROPIC_API_KEY", "key");
    expect((await read()).map(({ model, name, whole, readings }) => [model, name, whole, readings.map((one) => [one.model, one.usedPct])])).toEqual([["claude", undefined, true, [["claude", 1], ["claude", 10]]], [work.id, "Work", true, [[work.id, 1], [work.id, 70]]]]);
    expect(starts("claude").filter(({ args }) => args.includes("--input-format")).map((start) => [start.home, start.env.includes("ANTHROPIC_API_KEY")]).sort()).toEqual([[accountHome(work.id), false], [join(home, ".claude"), true]].sort());
    // A folder that the program does not name is not sure to be its own, so nothing is asked there.
    flag("old-claude");
    expect((await refreshQuotaStatus(undefined, { only: [work.id] }))[0]).toMatchObject({ signedIn: null, readings: [] });
    expect(starts("claude").filter(({ args }) => args.includes("--input-format"))).toHaveLength(2);
    flag("old-claude", false); flag("claude-swap");
    for (const status of await read()) { expect(status).toMatchObject({ failed: true, readings: [], since: expect.any(String) }); expect(status.whole).toBeUndefined(); }
    expect(JSON.stringify(await read())).not.toContain("example.com");
    // Neither the other name of this login, nor a model, nor an account that is gone, is one that could be asked.
    expect(await refreshQuotaStatus(undefined, { only: ["claude@login", "claude/opus", `${work.id}/opus`, "claude@00000000", "ollama"] })).toEqual([]);
  });
  it("is not removed while it is asked, because its program could write into its folder again", async () => {
    const work = add("claude", "Work", { email: "work@example.com" }), asking = refreshQuotaStatus(undefined, { only: [work.id] });
    await vi.waitFor(() => expect(accountInUse(work.id)).toBe(true));
    await expect(removeAccount(work.id, signOutAccount)).rejects.toThrow("answering or signing in now");
    expect(await asking).toMatchObject([{ model: work.id, whole: true }]);
    await removeAccount(work.id, signOutAccount);
    expect([accounts(), await refreshQuotaStatus(undefined, { only: [work.id] })]).toEqual([[], []]);
  });
  it("ends the limit of an account by what that account says later, and never by what another one says", async () => {
    updateSettings(db, { general: { onboardingCompleted: true } });
    const work = add("claude", "Work", { email: "work@example.com", used: 100 }), asked = () => starts("claude").filter(({ args }) => args.includes("--input-format")).map((start) => start.home);
    const read = async (...only: string[]) => new LimitChecks(db).read(await refreshQuotaStatus(undefined, { only }));
    chooseAccount(work.id); order("claude", "codex");
    const skips = async () => { const { modelUsed, routing } = await chat("quota"); return [modelUsed, routing!.skipped.map(({ model }) => model)]; };
    expect(await skips()).toEqual(["codex", [work.id]]);
    expect(new LimitChecks(db).atLimit()).toEqual([work.id]);
    // The login of this computer has all its room, and that says nothing about this account.
    await read("claude");
    expect(await skips()).toEqual(["codex", []]);
    await lookAtLimits(db, new AbortController().signal);
    expect(asked()).toEqual([join(home, ".claude"), accountHome(work.id)]);
    expect(await skips()).toEqual(["codex", []]);
    // Its week began anew before the time that it had given.
    signedIn(accountHome(work.id)!, { email: "work@example.com", used: 5 });
    await lookAtLimits(db, new AbortController().signal);
    expect(new LimitChecks(db).atLimit()).toEqual([]);
    expect(await skips()).toEqual([work.id, []]);
    await lookAtLimits(db, new AbortController().signal);
    expect(asked()).toHaveLength(3);
  });
  it("ranks each account by its own number, keeps the reserve of each, and never counts one that is used up for another", async () => {
    const me = join(home, ".codex"), work = add("codex", "Work", { email: "work@example.com", used: 97, hours: 96 }), ranks = () => quotaOrder(db, ["claude", "codex"]).map(({ model, why }) => [model, why.params?.left ?? why.key]);
    const read = async () => new LimitChecks(db).read(await refreshQuotaStatus()), room = (...ids: string[]) => { order(...ids); return taskRoutingEnvironmentOf(db, { offline: false }).hasQuotaHeadroom; };
    signedIn(me, { email: "me@example.com", used: 10, hours: 36 }); signedIn(join(home, ".claude"), { email: "me@example.com", used: 40, hours: 120 });
    order("claude", "codex"); await read();
    // An account is asked only once it is in the order, and what is left of it is shown all the same.
    expect(programRooms(db, ["claude", "codex"]).map(({ model, left, off }) => [model, left, off])).toEqual([["codex", 90, undefined], ["claude", 60, undefined], [work.id, 3, true]]);
    order(work.id, "claude", "codex");
    expect(ranks()).toEqual([["codex", 90], ["claude", 60], [work.id, "Only the {reserve}% that you keep is left."]]);
    expect((await chat("quota")).routing).toMatchObject({ reason: expect.stringMatching(/^90% of its weekly limit is left/) });
    // The choice says who is meant by the plain name. It moves no number from one to the other.
    chooseAccount(work.id); order("codex", "claude", "codex@login");
    expect(ranks()).toEqual([["codex", 90], ["claude", 60], [work.id, "Only the {reserve}% that you keep is left."]]);
    expect([room("codex"), room("codex@login")]).toEqual([false, true]);
    updateSettings(db, { models: { reserves: { [work.id]: 0 } } });
    expect([room("codex"), room("codex@login")]).toEqual([true, true]);

    signedIn(accountHome(work.id)!, { email: "work@example.com", used: 100, hours: 96 });
    order("codex", "claude", "codex@login"); await read();
    expect(ranks().slice(0, 2)).toEqual([["codex", 90], ["claude", 60]]);
    expect([room("codex"), room("codex@login")]).toEqual([false, true]);
    // And the other way round.
    signedIn(accountHome(work.id)!, { email: "work@example.com", used: 20, hours: 96 }); signedIn(me, { email: "me@example.com", used: 100, hours: 36 });
    order("codex", "claude", "codex@login"); await read();
    expect(ranks().slice(0, 2)).toEqual([[work.id, 80], ["claude", 60]]);
    expect([room("codex"), room("codex@login")]).toEqual([true, false]);
    order("codex", "claude", "codex@login");
    expect((await chat("quota")).modelUsed).toBe(work.id);
  });
  it("uses no number of the one who was signed in before, and that of the new one at once", async () => {
    const me = join(home, ".codex"), read = async () => new LimitChecks(db).read(await refreshQuotaStatus()), left = (model: string) => new LimitLog(db).list().filter((one) => one.model === model && one.window === "seven_day").map(({ usedPct }) => usedPct);
    const work = add("codex", "Work", { email: "work@example.com", used: 60, hours: 90 }), pause = () => new Promise((resolve) => setTimeout(resolve, 5));
    signedIn(me, { email: "me@example.com", used: 30, hours: 90 });
    await read(); await pause();
    expect([left("codex"), left(work.id), left("claude")]).toEqual([[30], [60], [10]]);
    signedIn(me, { email: "new@example.com", used: 7, hours: 90 });
    await read(); await pause();
    expect([left("codex"), left(work.id)]).toEqual([[7], [60]]);
    // Only looked at, and not asked for a number yet.
    signedIn(accountHome(work.id)!, { email: "other@example.com", used: 1, hours: 90 }); signedIn(join(home, ".claude"), { email: "new@example.com" });
    await accountStatus(work.id); await accountStatus("claude");
    expect([left("codex"), left(work.id), left("claude")]).toEqual([[7], [], []]);
    await pause(); await read();
    expect([left("codex"), left(work.id), left("claude")]).toEqual([[7], [1], [10]]);
    rmSync(join(me, "who.json")); await read();
    expect([left("codex"), left(work.id)]).toEqual([[], [1]]);
  });
  it("does not hold against the next one who signs in that the last one was refused although there was room", async () => {
    const checks = new LimitChecks(db), at = (minutes: number) => new Date(Date.now() + minutes * 60_000), wait = () => checks.waits("claude", undefined, false, new Date());
    checks.read(await refreshQuotaStatus(undefined, { only: ["claude"] }));
    checks.refused("claude", {}, { began: new Date(), now: new Date() });
    expect(wait()).toBeDefined();
    const old = await refreshQuotaStatus(undefined, { only: ["claude"] });
    await new Promise((resolve) => setTimeout(resolve, 5));
    signedIn(join(home, ".claude"), { email: "new@example.com", used: 100 });
    const next = await refreshQuotaStatus(undefined, { only: ["claude"] });
    expect(wait()).toBeUndefined();
    checks.read(next); checks.read(old, at(0.1));
    expect(checks.ended("claude", { at: at(-60).toISOString() }, undefined, at(0.1))).toBe(false);
  });
});

describe("what a program may do beyond Manual", () => {
  it("is allowed for the login of this computer, and an added account is no program that such a yes could be for", () => {
    expect([isCliPermissionCli(ledgerOf("claude")), isCliPermissionCli(ledgerOf("claude@1a2b3c4d/opus"))]).toEqual([true, false]);
  });

  it("does not go to an added account when that one is chosen, and the login of this computer has it again after that", async () => {
    new CliPermissionStore(db).setPreset("claude", "auto");
    const acts = () => mayAct(db, ledgerOf(atAccount("claude")), { picked: true, outside: false }).acts;
    expect(acts()).toBe(true);
    chooseAccount(add("claude", "Work", { email: "work@example.com" }).id);
    expect(acts()).toBe(false);
    expect(await answerChat(db, { message: "What is new?", modelId: "claude", contextSnippets: [], recordStats: { total: 0, tasks: 0, projects: 0, events: 0 } }, { turn: { picked: true, outside: false } })).toMatchObject({ reply: "From work@example.com" });
    expect(messages("claude").at(-1)!.args.join(" ")).toContain("--permission-mode dontAsk");
    chooseAccount("claude@login");
    expect(acts()).toBe(true);
  });
});

describe("jobs and Tasks", () => {
  it("start a prompt of the scheduler with the account that is chosen at that moment", async () => {
    const work = add("claude", "Work", { email: "work@example.com" }), signal = new AbortController().signal;
    const run = () => STEPS.prompt!.run({ db, prompt: { name: "Morning", prompt: "Good morning", modelId: "claude", onDevice: false }, signal } as unknown as StepCall);
    expect(await run()).toMatchObject({ log: "From me@example.com" });
    chooseAccount(work.id);
    expect(await run()).toMatchObject({ log: "From work@example.com", summary: expect.stringContaining("Claude Code (Work) answered") });
  });
  it("name the account in what the user agrees to", async () => {
    const work = add("claude", "Work"), to = { model: `${work.id}/opus`, place: await placeOf(`${work.id}/opus`) };
    expect(to.place).toEqual({ at: "provider", name: "Claude Code (Work)" });
    expect(taskWorkerProvider(to)).toBe("claude");
    expect(taskWorkerProvider({ model: work.id, place: { at: "provider", name: "Codex" } })).toBeUndefined();
  });
});

describe("signing in and removing", () => {
  const make = () => new AiInstaller({ home, platform: "linux" });
  it("uses the program's own sign-in in the folder of that account, and says that it is done only by the program's word", async () => {
    for (const program of ["claude", "codex"] as const) {
      const work = add(program, "Work"), installer = make();
      writeFileSync(join(bin, "next.json"), JSON.stringify({ email: "work@example.com" }));
      expect(installer.signIn(program, undefined, "one", work.id)).toMatchObject({ id: program, account: work.id });
      expect(accountInUse(work.id)).toBe(true);
      await expect(removeAccount(work.id, async () => true)).rejects.toThrow("answering or signing in now");
      await installer.settled();
      expect(installer.state("one")).toMatchObject({ step: "done", account: work.id });
      expect(starts(program).every((start) => start.home === accountHome(work.id))).toBe(true);
      expect(await accountStatus(work.id)).toMatchObject({ signedIn: true, who: { email: "work@example.com" } });
      await installer.close();
    }
  });
  it("does not call one ready that could mix with the others", async () => {
    const work = add("claude", "Work"), installer = make();
    writeFileSync(join(bin, "next.json"), JSON.stringify({ email: "work@example.com", method: "third_party" }));
    installer.signIn("claude", undefined, "one", work.id); await installer.settled();
    expect(installer.state("one")).toMatchObject({ step: "failed", problem: { key: expect.stringContaining("does not keep for each folder") } });
    await installer.close();
  });
  it("signs out first, takes the whole folder away, and lets the login of this computer answer again", async () => {
    const work = add("claude", "Work", { email: "work@example.com" }), other = add("claude", "Home", { email: "home@example.com" });
    chooseAccount(work.id);
    expect(await removeAccount(work.id, signOutAccount)).toEqual({ signedOut: true });
    expect(starts("claude").at(-1)).toMatchObject({ args: ["auth", "logout"], home: join(store, work.id.replace("@", "-"), "home") });
    expect(readdirSync(store).filter((name) => name.startsWith("claude"))).toEqual([other.id.replace("@", "-")]);
    expect([chosenAccount("claude"), accounts().map(({ id }) => id)]).toEqual(["login", [other.id]]);
    flag("no-logout");
    expect(await removeAccount(other.id, signOutAccount)).toEqual({ signedOut: false });
    await expect(askModel(work.id, { system: "", prompt: "Hi" })).rejects.toMatchObject({ unsent: true });
    // What a crash in the middle has left is nobody's account, and goes.
    mkdirSync(join(store, "claude-1a2b3c4d.gone")); writeFileSync(join(store, "keep.txt"), "");
    expect(accounts()).toEqual([]);
    tidyAccounts();
    expect(readdirSync(store)).toContain("keep.txt");
    expect(readdirSync(store)).not.toContain("claude-1a2b3c4d.gone");
  });
  it("says of a first look nothing about earlier reports, and of a damaged one that it is somebody else", () => {
    seeAccount("codex", "a", new Date("2030-01-01T00:00:00Z"));
    expect(JSON.parse(readFileSync(join(store, "seen-codex.json"), "utf8"))).toEqual({ mark: "a" });
    writeFileSync(join(store, "seen-codex.json"), "[");
    seeAccount("codex", "a", new Date("2030-01-02T00:00:00Z"));
    expect(JSON.parse(readFileSync(join(store, "seen-codex.json"), "utf8"))).toEqual({ mark: "a", changedAt: "2030-01-02T00:00:00.000Z" });
  });
});

describe("each program that can keep several logins", () => {
  it.each(ACCOUNT_PROGRAMS)("of %s signs in, says who it is and signs out in the folder of its account alone, without a key or token from the environment", async (program) => {
    installPrograms(bin, { grok: true });
    signedIn(join(home, `.${program}`), { email: "me@example.com" });
    const keys = { claude: ["ANTHROPIC_API_KEY"], codex: ["OPENAI_API_KEY", "CODEX_ACCESS_TOKEN"], grok: ["XAI_API_KEY", "GROK_AUTH", "GROK_AUTH_PATH", "GROK_HOME"] }[program];
    for (const name of keys) vi.stubEnv(name, join(home, `.${program}`));
    writeFileSync(join(bin, "next.json"), JSON.stringify({ email: "work@example.com" }));
    const work = add(program, "Work"), folder = accountHome(work.id)!, installer = new AiInstaller({ home, platform: "linux" });
    expect((await accountStatus(work.id)).signedIn).toBe(false);
    installer.signIn(program, undefined, undefined, work.id);
    await installer.settled();
    expect(installer.state()).toMatchObject({ id: program, step: "done", account: work.id });
    expect(await accountStatus(work.id)).toMatchObject({ signedIn: true, ...(program !== "grok" && { who: { email: "work@example.com" } }) });
    expect(existsSync(join(folder, "who.json"))).toBe(true);
    let end: unknown;
    expect(await removeAccount(work.id, async (run) => { end = run; return signOutAccount(run); })).toEqual({ signedOut: true });
    expect(end).toMatchObject({ home: folder });
    for (const start of starts(program)) { expect(start.home).toBe(folder); for (const name of keys.filter((name) => name !== "GROK_HOME")) expect(start.env).not.toContain(name); }
    expect(existsSync(join(home, `.${program}`, "who.json"))).toBe(true);
    await installer.close();
  });
  it("is asked nothing with a word that its own help does not list, because Grok would send that to its model", async () => {
    installPrograms(bin, { grok: true }); flag("old-grok");
    const work = add("grok", "Work", { email: "work@example.com" });
    expect(await accountStatus(work.id)).toMatchObject({ signedIn: null, problem: { key: expect.stringContaining("does not name the commands") } });
    expect((await removeAccount(work.id, signOutAccount)).signedOut).toBe(false);
    expect(starts("grok").map(({ args }) => args)).toEqual([["--help"], ["--help"]]);
  });
  it("answers with its own account, and is asked for the usage of each", async () => {
    installPrograms(bin, { grok: true });
    const work = add("grok", "Work", { email: "work@example.com" });
    expect(() => chooseAccount(work.id)).not.toThrow();
    expect(atAccount("grok")).toBe(work.id);
    chooseAccount("grok@login");
    expect(atAccount("grok")).toBe("grok");
    expect(withAccounts(await detectAvailableModels()).map(({ id }) => id)).toContain(work.id);
    await expect(askModel(work.id, { system: "s", prompt: "p" })).rejects.toMatchObject({ unsent: true });
    const theirs = () => starts("grok").filter(({ home }) => home === accountHome(work.id));
    expect(theirs()).toEqual([]);
    signedIn(join(home, ".grok"), { email: "me@example.com", used: 30 });
    vi.stubEnv("XAI_API_KEY", "key"); vi.stubEnv("GROK_HOME", join(home, ".grok"));
    const usage = async () => (await refreshQuotaStatus()).filter(({ model }) => model.startsWith("grok")).map(({ model, name, signedIn, readings }) => [model, name, signedIn, readings.map(({ usedPct }) => usedPct)]);
    expect(await usage()).toEqual([["grok", undefined, true, [30]], [work.id, "Work", true, [5]]]);
    signedIn(accountHome(work.id)!, { email: "work@example.com", used: 60 }); rmSync(join(home, ".grok", "who.json"));
    expect(await usage()).toEqual([["grok", undefined, false, []], [work.id, "Work", true, [60]]]);
    expect(theirs().filter(({ args }) => args.join() !== "--help").map(({ args, env }) => [args.join(" "), env])).toEqual(Array(2).fill(["agent --no-leader stdio", ["GROK_DISABLE_AUTOUPDATER", "GROK_HOME", "GROK_MEMORY"]]));
    expect(new LimitChecks(db).atLimit()).toEqual([]);
  });
});
