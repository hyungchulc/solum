import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  bypassCapabilityFingerprint, CLI_BYPASS_TERMS_VERSION, CLI_PERMISSION_CLIS, CLI_PERMISSION_MAP, CliPermissionStore,
  type CliPermissionCli, type CliPresetMapping,
} from "@solum/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { MANAGED_HTTP_HEADER, MANAGED_NONCE_HEADER, managedHttpVerifier } from "./managedLaunch.js";

let workspaceDir: string;
let ctx: SolumContext;
let server: http.Server;
let token: string;
/** What each program says of itself when Solum looks, and nothing of it is started. */
let installed: Partial<Record<CliPermissionCli, { version: string; flags: string[]; accepts: string[] }>>;

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-cli-permissions-api-"));
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  installed = {
    claude: { version: "2.1.197", flags: ["--permission-mode"], accepts: ["auto", "bypassPermissions"] },
    codex: { version: "0.163.0", flags: ["--approve-for-me", "--dangerously-bypass-approvals-and-sandbox"], accepts: [] },
    grok: { version: "1.0.116", flags: ["--permission-mode", "--sandbox"], accepts: ["auto", "workspace", "off", "bypassPermissions"] },
  };
  ctx.cliProbe = async (cli) => installed[cli] ? { cli, status: "ok", capabilities: installed[cli]! } : { cli, status: "missing", capabilities: { version: null, flags: [], accepts: [] } };
  const challenge = randomBytes(32).toString("hex");
  token = createHash("sha256").update("solum-managed-http-v1\0").update(challenge).digest("hex");
  server = createSolumServer(ctx, http.createServer(), managedHttpVerifier(Buffer.from(challenge)));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  await rm(workspaceDir, { recursive: true, force: true });
});

/** As the app asks: with its proof on the same connection, and for this workspace. A header that is given wins, and undefined leaves it out. */
async function call(method: string, route: string, body?: unknown, headers: Record<string, string | undefined> = {}) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 }), text = body === undefined ? undefined : JSON.stringify(body);
  const send = (method: string, path: string, given: Record<string, string | undefined>, text?: string) => new Promise<{ status: number; data: any }>((resolve, reject) => {
    const all = Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined)) as Record<string, string>;
    const req = http.request({ host: "127.0.0.1", port: (server.address() as { port: number }).port, method, path, agent, headers: { ...all, ...(text !== undefined && { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(text)) }) } }, (res) => {
      let raw = "";
      res.on("data", (chunk) => { raw += chunk; });
      res.on("end", () => resolve({ status: res.statusCode!, data: raw ? JSON.parse(raw) : undefined }));
    });
    req.on("error", reject);
    req.end(text);
  });
  try {
    expect((await send("GET", "/api/managed-proof", { [MANAGED_NONCE_HEADER]: randomBytes(32).toString("hex") })).status).toBe(204);
    return await send(method, route, { "X-Solum-Workspace": ctx.workspaceKey, ...headers, [MANAGED_HTTP_HEADER]: token }, text);
  } finally {
    agent.destroy();
  }
}

async function ok(method: string, route: string, body?: unknown, headers: Record<string, string | undefined> = ASKED) {
  const { status, data } = await call(method, route, body, headers);
  expect(status, JSON.stringify(data)).toBe(200);
  return data;
}
const ASKED = { "X-Solum-Request": "1" };
const DAY = 86_400_000;

const store = () => new CliPermissionStore(ctx.db);
const bypassArgs = (cli: CliPermissionCli): readonly string[] => {
  const mapping = CLI_PERMISSION_MAP[cli].bypass;
  if (!mapping.supported) throw new Error(`${cli} has no Bypass mapping`);
  return (mapping as Extract<CliPresetMapping, { supported: true }>).args;
};
const fingerprint = (cli: CliPermissionCli, version: string) => bypassCapabilityFingerprint(cli, version, bypassArgs(cli));
const opusCaps = (version: string) => ({ version, flags: ["--permission-mode"], accepts: ["bypassPermissions"] });
const gptCaps = (version: string) => ({ version, flags: ["--dangerously-bypass-approvals-and-sandbox"], accepts: [] });

const acceptBody = (cli: CliPermissionCli, version: string, more: Record<string, unknown> = {}) => ({
  cliVersion: version,
  capabilityFingerprint: fingerprint(cli, version),
  termsVersion: CLI_BYPASS_TERMS_VERSION,
  affirmative: true,
  ...more,
});

const settingsChanges = () => ctx.db.listAudit({ limit: 200 }).filter(({ action }) => action === "settings_change");
const auditRows = () => ctx.db.sqlite.prepare("SELECT * FROM cli_bypass_audit ORDER BY id DESC").all() as Record<string, unknown>[];
const consentRows = () => ctx.db.sqlite.prepare("SELECT * FROM cli_bypass_consents").all() as Record<string, unknown>[];

const entryOf = (status: { clis: { cli: string }[] }, cli: string) => status.clis.find((entry) => entry.cli === cli) as Record<string, unknown>;

describe("CLI permission presets API (#525, Slice 4)", () => {
  it("starts every CLI on Manual with no consent and an empty Bypass audit log", async () => {
    const status = await ok("GET", "/api/cli-permissions");
    expect(status.clis.map(({ cli }: { cli: string }) => cli)).toEqual([...CLI_PERMISSION_CLIS]);
    for (const entry of status.clis) {
      expect(entry).toMatchObject({
        preset: "manual", updatedAt: null, consent: null, consentStatus: "missing", termsVersion: CLI_BYPASS_TERMS_VERSION,
      });
    }
    expect(entryOf(status, "opencode")).toMatchObject({ bypassSupported: false, bypassReason: expect.stringContaining("OpenCode") });
    for (const cli of ["claude", "codex", "grok", "agy"]) expect(entryOf(status, cli)).toMatchObject({ bypassSupported: true });
    expect(entryOf(status, "claude").bypassReason).toBeUndefined();
    expect(status.audit).toEqual({ total: 0, recent: [] });
    expect(await ok("GET", "/api/cli-permissions/audit")).toEqual({ entries: [], limit: 50 });
    for (const cli of CLI_PERMISSION_CLIS) expect(store().getPreset(cli)).toBe("manual");
  });

  it("sets Manual or Auto for one CLI, lists the choice, and refuses anything else with 400", async () => {
    const auto = await ok("PUT", "/api/cli-permissions/claude/preset", { preset: "auto" });
    expect(auto.preset).toBe("auto");
    expect(entryOf(auto, "claude")).toMatchObject({ preset: "auto", updatedAt: expect.any(String), consentStatus: "missing" });
    expect(entryOf(auto, "codex")).toMatchObject({ preset: "manual", updatedAt: null });
    expect(store().getPreset("claude")).toBe("auto");
    expect((await ok("GET", "/api/cli-permissions")).clis.find(({ cli }: { cli: string }) => cli === "claude").preset).toBe("auto");

    const manual = await ok("PUT", "/api/cli-permissions/claude/preset", { preset: "manual" });
    expect(manual.preset).toBe("manual");
    expect(store().getPreset("claude")).toBe("manual");
    expect(settingsChanges().map(({ target }) => target)).toEqual([
      "set the CLI permission preset of claude to manual",
      "set the CLI permission preset of claude to auto",
    ]);

    // Another CLI's choice is its own, and the preset route never touches the Bypass path.
    await ok("PUT", "/api/cli-permissions/codex/preset", { preset: "auto" });
    expect(store().getPreset("codex")).toBe("auto");
    expect(store().getPreset("claude")).toBe("manual");

    const invalid: unknown[] = [{}, { preset: null }, { preset: "yolo" }, { preset: "AUTO" }, { preset: "Bypass" }, { preset: 1 }, { preset: ["auto"] }];
    for (const body of invalid) expect((await call("PUT", "/api/cli-permissions/agy/preset", body, ASKED)).status, JSON.stringify(body)).toBe(400);
    expect((await call("PUT", "/api/cli-permissions/nope/preset", { preset: "auto" }, ASKED)).status).toBe(400);
    expect((await call("PUT", "/api/cli-permissions/%20/preset", { preset: "auto" }, ASKED)).status).toBe(400);
    expect(store().getPreset("agy")).toBe("manual");
    expect(settingsChanges()).toHaveLength(3);
  });

  it("refuses Bypass on the preset route with 400 and leaves no preset, consent or audit entry", async () => {
    for (const preset of ["bypass", "Bypass", "BYPASS"]) {
      const refused = await call("PUT", "/api/cli-permissions/claude/preset", { preset });
      expect(refused.status).toBe(400);
      expect(refused.data.error).toContain("accept-bypass");
    }
    expect(store().getPreset("claude")).toBe("manual");
    expect(store().getConsent("claude")).toBeUndefined();
    expect(settingsChanges()).toEqual([]);
    expect(consentRows()).toEqual([]);
  });

  it("accepts Bypass with the warning dialog's exact version, plan fingerprint and terms, and resolves it on chat only", async () => {
    const version = "2.1.197", fp = fingerprint("claude", version);
    const accepted = await ok("POST", "/api/cli-permissions/claude/accept-bypass", acceptBody("claude", version));
    expect(accepted.consent).toMatchObject({
      cli: "claude", cliVersion: version, termsVersion: CLI_BYPASS_TERMS_VERSION, capabilityFingerprint: fp, acceptedAt: expect.any(String),
    });
    expect(accepted.consent.revokedAt).toBeUndefined();
    expect(entryOf(accepted, "claude")).toMatchObject({
      preset: "bypass", consentStatus: "active", consent: expect.objectContaining({ cliVersion: version, capabilityFingerprint: fp }),
    });
    expect(entryOf(accepted, "codex")).toMatchObject({ preset: "manual", consent: null, consentStatus: "missing" });
    expect(store().getPreset("claude")).toBe("bypass");

    // The stored consent lets Bypass run on the direct chat path for that CLI version and plan, and nowhere else.
    const caps = opusCaps(version);
    expect(store().resolve({ cli: "claude", path: "chat", capabilities: caps })).toMatchObject({
      ok: true, requested: "bypass", effective: "bypass", downgraded: false, args: ["--permission-mode", "bypassPermissions"],
    });
    for (const unattended of ["background", "scheduler", "messenger", "external_agent", "unknown"]) {
      expect(store().resolve({ cli: "claude", path: unattended, capabilities: caps })).toMatchObject({
        ok: true, effective: "manual", downgraded: true, downgradeReason: "unattended_path", args: ["--permission-mode", "dontAsk", "--tools", ""],
      });
    }
    // A newer installed CLI version no longer matches the stored consent and asks again.
    expect(store().resolve({ cli: "claude", path: "chat", capabilities: opusCaps("2.1.198") })).toMatchObject({
      ok: true, effective: "manual", downgraded: true, downgradeReason: "bypass_consent_required",
    });
    expect(entryOf(await ok("GET", "/api/cli-permissions"), "claude")).toMatchObject({ consentStatus: "version_changed" });

    installed.claude!.version = "2.1.198";
    // Re-consent for the newer version replaces the record and Bypass runs again.
    const renewed = await ok("POST", "/api/cli-permissions/claude/accept-bypass", acceptBody("claude", "2.1.198"));
    expect(entryOf(renewed, "claude")).toMatchObject({ preset: "bypass", consentStatus: "active", consent: expect.objectContaining({ cliVersion: "2.1.198" }) });
    expect(store().resolve({ cli: "claude", path: "chat", capabilities: opusCaps("2.1.198") })).toMatchObject({ ok: true, effective: "bypass" });
  });

  it("refuses accept-bypass for OpenCode, a wrong fingerprint or version, stale terms and anything but an explicit affirmative", async () => {
    const version = "2.1.197", good = acceptBody("claude", version);
    // OpenCode documents no Bypass mode, so no body can consent to it.
    const opencode = await call("POST", "/api/cli-permissions/opencode/accept-bypass", {
      cliVersion: "2.0.1", capabilityFingerprint: "0".repeat(16), termsVersion: CLI_BYPASS_TERMS_VERSION, affirmative: true,
    }, ASKED);
    expect(opencode.status).toBe(400);
    expect(opencode.data.error).toContain("no Bypass permissions mode");

    const cases: [string, unknown][] = [
      ["wrong fingerprint", { ...good, capabilityFingerprint: "a".repeat(16) }],
      ["fingerprint of another CLI", { ...good, capabilityFingerprint: fingerprint("codex", version) }],
      ["fingerprint of another version (version mismatch)", { ...good, cliVersion: "2.1.198" }],
      ["fingerprint from another version sent as this one", { ...good, capabilityFingerprint: fingerprint("claude", "2.1.198") }],
      ["cliVersion is not a version", { ...good, cliVersion: "latest", capabilityFingerprint: fingerprint("claude", "latest") }],
      ["future terms", { ...good, termsVersion: CLI_BYPASS_TERMS_VERSION + 1 }],
      ["terms as text", { ...good, termsVersion: String(CLI_BYPASS_TERMS_VERSION) }],
      ["terms missing", { cliVersion: good.cliVersion, capabilityFingerprint: good.capabilityFingerprint, affirmative: true }],
      ["terms as a fraction", { ...good, termsVersion: 1.5 }],
      ["affirmative false", { ...good, affirmative: false }],
      ["affirmative as text", { ...good, affirmative: "true" }],
      ["affirmative as 1", { ...good, affirmative: 1 }],
      ["affirmative missing", { cliVersion: good.cliVersion, capabilityFingerprint: good.capabilityFingerprint, termsVersion: good.termsVersion }],
      ["cliVersion missing", { ...good, cliVersion: undefined }],
      ["cliVersion blank", { ...good, cliVersion: "   " }],
      ["cliVersion with a control character", { ...good, cliVersion: "2.1.197\n2.1.198" }],
      ["cliVersion too long", { ...good, cliVersion: "2.1.197-" + "9".repeat(80) }],
      ["fingerprint missing", { ...good, capabilityFingerprint: undefined }],
      ["fingerprint too long", { ...good, capabilityFingerprint: "a".repeat(81) }],
      ["fingerprint with a control character", { ...good, capabilityFingerprint: "a".repeat(15) + "\t" }],
    ];
    for (const [label, body] of cases) {
      const answer = await call("POST", "/api/cli-permissions/claude/accept-bypass", body, ASKED);
      expect(answer.status, label).toBe(400);
    }
    for (const cli of ["nope", "%20"]) {
      expect((await call("POST", `/api/cli-permissions/${cli}/accept-bypass`, good, ASKED)).status).toBe(400);
    }

    // Nothing was stored, no audit row was written, and every CLI is still Manual.
    const status = await ok("GET", "/api/cli-permissions");
    for (const entry of status.clis) expect(entry).toMatchObject({ preset: "manual", consent: null, consentStatus: "missing" });
    expect(consentRows()).toEqual([]);
    expect(auditRows()).toEqual([]);
    expect(settingsChanges()).toEqual([]);
  });

  it("revokes Bypass at once back to Manual, leaves other CLIs alone, and changes nothing when there is nothing to revoke", async () => {
    await ok("POST", "/api/cli-permissions/claude/accept-bypass", acceptBody("claude", "2.1.197"));
    await ok("POST", "/api/cli-permissions/codex/accept-bypass", acceptBody("codex", "0.163.0"));

    const revoked = await ok("POST", "/api/cli-permissions/claude/revoke-bypass");
    expect(revoked.revoked).toBe(true);
    expect(entryOf(revoked, "claude")).toMatchObject({ preset: "manual", consentStatus: "revoked", consent: expect.objectContaining({ revokedAt: expect.any(String) }) });
    const revokedAt = (entryOf(revoked, "claude") as { consent: { revokedAt: string } }).consent.revokedAt;
    expect(entryOf(revoked, "codex")).toMatchObject({ preset: "bypass", consentStatus: "active" });
    expect(store().getPreset("claude")).toBe("manual");
    expect(store().bypassConsentStatus("claude", opusCaps("2.1.197")).status).toBe("revoked");
    expect(store().resolve({ cli: "claude", path: "chat", capabilities: opusCaps("2.1.197") })).toMatchObject({ ok: true, effective: "manual" });
    expect(store().resolve({ cli: "codex", path: "chat", capabilities: gptCaps("0.163.0") })).toMatchObject({ ok: true, effective: "bypass" });

    // Revoking again, or revoking a CLI that never consented, is not a change and is not audited.
    const before = settingsChanges().length;
    const again = await ok("POST", "/api/cli-permissions/claude/revoke-bypass");
    expect(again.revoked).toBe(false);
    expect((entryOf(again, "claude") as { consent: { revokedAt: string } }).consent.revokedAt).toBe(revokedAt);
    const none = await ok("POST", "/api/cli-permissions/grok/revoke-bypass");
    expect(none.revoked).toBe(false);
    expect(entryOf(none, "grok")).toMatchObject({ preset: "manual", consent: null, consentStatus: "missing" });
    expect(settingsChanges().length).toBe(before);
    expect((await call("POST", "/api/cli-permissions/nope/revoke-bypass")).status).toBe(400);
  });

  it("lists the Bypass audit rows newest first, clamps the limit, filters by CLI and summarizes the latest five", async () => {
    for (let index = 0; index < 6; index++) {
      const cli: CliPermissionCli = index % 2 === 0 ? "claude" : "grok";
      store().recordBypassAudit({
        cli, cliVersion: cli === "claude" ? "2.1.197" : "1.0.116", args: bypassArgs(cli), cwd: `/Users/me/project-${index}`, path: "chat",
        startedAt: `2026-12-30T01:0${index}:00.000Z`, endedAt: `2026-12-30T01:0${index}:01.000Z`, outcome: "answered", exitCode: 0,
      });
    }

    const all = await ok("GET", "/api/cli-permissions/audit");
    expect(all.limit).toBe(50);
    expect(all.entries).toHaveLength(6);
    expect(all.entries.map(({ cwd }: { cwd: string }) => cwd)).toEqual([5, 4, 3, 2, 1, 0].map((index) => `/Users/me/project-${index}`));
    expect(all.entries[0]).toMatchObject({
      kind: "cli_permission_bypass", cli: "grok", cliVersion: "1.0.116", preset: "bypass", path: "chat", outcome: "answered", exitCode: 0,
      termsVersion: CLI_BYPASS_TERMS_VERSION, durationMs: 1000,
    });

    const two = await ok("GET", "/api/cli-permissions/audit?limit=2");
    expect(two.limit).toBe(2);
    expect(two.entries.map(({ cwd }: { cwd: string }) => cwd)).toEqual(["/Users/me/project-5", "/Users/me/project-4"]);

    const clamped = await ok("GET", "/api/cli-permissions/audit?limit=999999");
    expect(clamped.limit).toBe(500);
    expect(clamped.entries).toHaveLength(6);
    const zero = await ok("GET", "/api/cli-permissions/audit?limit=0");
    expect(zero.limit).toBe(1);
    expect(zero.entries).toHaveLength(1);
    const one = await ok("GET", "/api/cli-permissions/audit?limit=1");
    expect(one.entries).toHaveLength(1);

    const grok = await ok("GET", "/api/cli-permissions/audit?cli=grok&limit=10");
    expect(grok.entries).toHaveLength(3);
    expect(grok.entries.every(({ cli }: { cli: string }) => cli === "grok")).toBe(true);
    const noMatch = await ok("GET", "/api/cli-permissions/audit?cli=agy");
    expect(noMatch.entries).toEqual([]);

    for (const query of ["limit=-1", "limit=abc", "limit=1.5", "cli=nope"]) {
      expect((await call("GET", `/api/cli-permissions/audit?${query}`)).status, query).toBe(400);
    }

    const status = await ok("GET", "/api/cli-permissions");
    expect(status.audit.total).toBe(6);
    expect(status.audit.recent).toHaveLength(5);
    expect(status.audit.recent.map(({ cwd }: { cwd: string }) => cwd)).toEqual([5, 4, 3, 2, 1].map((index) => `/Users/me/project-${index}`));
  });

  it("records every change as the user's own settings_change with fixed words, and never a prompt, token or secret", async () => {
    const prompt = "PRIVATE-PROMPT-TEXT", token = "sk-PRIVATE-TOKEN-0123456789";
    await ok("PUT", "/api/cli-permissions/claude/preset", { preset: "auto", prompt, token });
    await ok("POST", "/api/cli-permissions/claude/accept-bypass", acceptBody("claude", "2.1.197", { prompt, token, message: "private message", env: { KEY: "value" } }));
    await ok("POST", "/api/cli-permissions/claude/revoke-bypass", { prompt, token });
    await ok("POST", "/api/cli-permissions/codex/accept-bypass", acceptBody("codex", "0.163.0", { token }));

    expect(settingsChanges().map(({ target }) => target)).toEqual(expect.arrayContaining([
      "set the CLI permission preset of claude to auto",
      "give claude 2.1.197 Bypass permissions",
      "revoke the Bypass permissions of claude",
      "give codex 0.163.0 Bypass permissions",
    ]));
    const entries = settingsChanges();
    expect(entries.every(({ allowed, provenance, actor }) => allowed && provenance === "user_direct" && actor === "desktop_ui")).toBe(true);

    // A Bypass audit row passed a prompt and a token beside its whitelisted fields; the store keeps neither and masks a key in an argument.
    store().recordBypassAudit({
      cli: "codex", cliVersion: "0.163.0", args: [...bypassArgs("codex"), `--api-key=${token}`], cwd: "/Users/me/project", path: "chat",
      startedAt: "2026-12-30T01:00:00.000Z", endedAt: "2026-12-30T01:00:02.000Z", outcome: "answered", exitCode: 0,
      prompt, token, notes: "private notes",
    } as unknown as Parameters<CliPermissionStore["recordBypassAudit"]>[0]);

    const listed = await ok("GET", "/api/cli-permissions/audit");
    const status = await ok("GET", "/api/cli-permissions");
    const everything = JSON.stringify([entries, consentRows(), auditRows(), listed, status]);
    expect(everything).not.toContain(prompt);
    expect(everything).not.toContain(token);
    expect(everything).not.toContain("private message");
    expect(everything).not.toContain("private notes");
    expect(everything).toContain("--api-key=[redacted]");
  });
});

describe("CLI permission audit pagination, prune and local boundary (#525, Slice 6)", () => {
  const recordAt = (cli: CliPermissionCli, at: Date) => store().recordBypassAudit({
    cli, cliVersion: cli === "claude" ? "2.1.197" : "1.0.116", args: bypassArgs(cli), cwd: `/Users/me/project-${cli}`,
    path: "chat", startedAt: at.toISOString(), endedAt: new Date(at.getTime() + 1000).toISOString(), outcome: "answered", exitCode: 0,
  }, at);

  it("pages the Bypass audit log by cursor with a cli filter and refuses a bad cursor", async () => {
    const base = Date.parse("2026-12-30T01:00:00.000Z");
    for (let index = 0; index < 6; index++) recordAt(index % 2 === 0 ? "claude" : "grok", new Date(base + index * 1000));

    const first = await ok("GET", "/api/cli-permissions/audit?limit=2");
    expect(first.limit).toBe(2);
    expect(first.entries.map(({ id }: { id: number }) => id)).toEqual([6, 5]);
    expect(first.nextBefore).toBe(5);
    const ids: number[] = first.entries.map(({ id }: { id: number }) => id);
    let before: number = first.nextBefore;
    for (;;) {
      const page = await ok("GET", `/api/cli-permissions/audit?limit=2&before=${before}`);
      expect(page.limit).toBe(2);
      ids.push(...page.entries.map(({ id }: { id: number }) => id));
      if (page.nextBefore === undefined) { expect(page).not.toHaveProperty("nextBefore"); break; }
      before = page.nextBefore;
    }
    expect(ids).toEqual([6, 5, 4, 3, 2, 1]);
    expect(new Set(ids).size).toBe(6);

    // The cli filter combines with the cursor, and the last page carries no nextBefore.
    const grokFirst = await ok("GET", "/api/cli-permissions/audit?cli=grok&limit=1");
    expect(grokFirst.entries.map(({ id }: { id: number }) => id)).toEqual([6]);
    expect(grokFirst.nextBefore).toBe(6);
    const grokSecond = await ok("GET", `/api/cli-permissions/audit?cli=grok&limit=1&before=${grokFirst.nextBefore}`);
    expect(grokSecond.entries.map(({ id }: { id: number }) => id)).toEqual([4]);
    expect(grokSecond.nextBefore).toBe(4);
    const grokLast = await ok("GET", `/api/cli-permissions/audit?cli=grok&limit=1&before=${grokSecond.nextBefore}`);
    expect(grokLast.entries.map(({ id }: { id: number }) => id)).toEqual([2]);
    expect(grokLast).not.toHaveProperty("nextBefore");
    expect(grokLast.limit).toBe(1);
    expect(await ok("GET", "/api/cli-permissions/audit?cli=agy")).toEqual({ entries: [], limit: 50 });

    // A cursor at or below the oldest row is a valid empty page.
    expect(await ok("GET", "/api/cli-permissions/audit?before=1")).toEqual({ entries: [], limit: 50 });
    expect(await ok("GET", "/api/cli-permissions/audit?before=0")).toEqual({ entries: [], limit: 50 });

    // A row recorded while paging gets a higher id and never shifts an older page.
    recordAt("claude", new Date(base + 60_000));
    const older = await ok("GET", `/api/cli-permissions/audit?limit=2&before=${first.nextBefore}`);
    expect(older.entries.map(({ id }: { id: number }) => id)).toEqual([4, 3]);

    // Each entry is the whitelisted audit record only: no prompt, message, note, token or environment.
    expect(Object.keys(first.entries[0]).sort()).toEqual([
      "args", "cli", "cliVersion", "cwd", "durationMs", "endedAt", "exitCode", "id", "kind", "outcome", "path", "preset", "recordedAt", "startedAt", "termsVersion",
    ]);

    for (const query of ["before=abc", "before=-1", "before=1.5", "before=1e3", "before=%202", "before=1234567890123456", "cli=nope", "limit=abc"]) {
      expect((await call("GET", `/api/cli-permissions/audit?${query}`)).status, query).toBe(400);
    }

    // The audit read sits behind the daemon's local boundary: another website or another workspace is refused.
    expect((await call("GET", "/api/cli-permissions/audit", undefined, { Origin: "https://untrusted.example" })).status).toBe(403);
    expect((await call("GET", "/api/cli-permissions/audit", undefined, { "X-Solum-Workspace": "another-workspace" })).status).toBe(409);
  });

  it("prunes old Bypass audit rows only behind X-Solum-Request and the delete_record gate, with bounds only", async () => {
    await ok("POST", "/api/cli-permissions/claude/accept-bypass", acceptBody("claude", "2.1.197"));
    const nowMs = Date.now();
    const old100 = recordAt("claude", new Date(nowMs - 100 * DAY));
    const old91 = recordAt("codex", new Date(nowMs - 91 * DAY));
    const recentTwoHours = recordAt("claude", new Date(nowMs - 7_200_000));
    const kept = recordAt("claude", new Date(nowMs - 10 * DAY));

    // Without the header of the user's app nothing is removed.
    const refused = await call("POST", "/api/cli-permissions/audit/prune", {});
    expect(refused.status).toBe(403);
    expect(refused.data.error).toContain("X-Solum-Request: 1");
    expect(auditRows()).toHaveLength(4);

    // Bad bounds are refused with 400 and nothing is removed.
    for (const bad of [{ olderThanDays: "abc" }, { olderThanDays: -1 }, { olderThanDays: 1.5 }, { maxRows: true }, { maxRows: 2.5 }]) {
      expect((await call("POST", "/api/cli-permissions/audit/prune", bad, ASKED)).status, JSON.stringify(bad)).toBe(400);
    }
    expect(auditRows()).toHaveLength(4);

    // Another website and another workspace are refused even with the header.
    expect((await call("POST", "/api/cli-permissions/audit/prune", {}, { ...ASKED, Origin: "https://untrusted.example" })).status).toBe(403);
    expect((await call("POST", "/api/cli-permissions/audit/prune", {}, { ...ASKED, "X-Solum-Workspace": "another-workspace" })).status).toBe(409);
    expect(auditRows()).toHaveLength(4);

    // An omitted body uses the defaults (90 days, 10,000 rows kept); only the count comes back.
    const pruned = await ok("POST", "/api/cli-permissions/audit/prune", undefined, ASKED);
    expect(pruned).toEqual({ deleted: 2 });
    expect(Object.keys(pruned)).toEqual(["deleted"]);
    const remaining = auditRows().map(({ id }) => Number(id));
    expect(remaining).not.toContain(old100.id);
    expect(remaining).not.toContain(old91.id);
    expect(remaining).toEqual(expect.arrayContaining([recentTwoHours.id, kept.id]));
    expect(remaining).toHaveLength(2);

    // The removal went through the user's own delete_record gate, with the bounds only — no row, path or argument.
    const gate = ctx.db.listAudit({ limit: 200 }).filter(({ action, provenance }) => action === "delete_record" && provenance === "user_direct");
    expect(gate).toHaveLength(1);
    expect(gate[0]).toMatchObject({ allowed: true, actor: "desktop_ui" });
    expect(gate[0]!.target).toContain("90 days");
    expect(gate[0]!.target).toContain("10000");
    const gateText = JSON.stringify(gate);
    expect(gateText).not.toContain("/Users/me/project-");
    expect(gateText).not.toContain("--permission-mode");

    // Pruning touches only the audit log: the preset and the Bypass consent stay active.
    expect(store().getPreset("claude")).toBe("bypass");
    expect(store().getConsent("claude")).toMatchObject({ cliVersion: "2.1.197" });
    expect(store().getConsent("claude")).not.toHaveProperty("invalidatedAt");
    expect(store().getConsent("claude")).not.toHaveProperty("revokedAt");

    // olderThanDays 0 clamps up to 1 day: the two-hour-old row stays, the 10-day-old row goes.
    expect(await ok("POST", "/api/cli-permissions/audit/prune", { olderThanDays: 0, maxRows: 100 }, ASKED)).toEqual({ deleted: 1 });
    expect(auditRows().map(({ id }) => Number(id))).toEqual([recentTwoHours.id]);
    expect(await ok("POST", "/api/cli-permissions/audit/prune", { olderThanDays: 1, maxRows: 100 }, ASKED)).toEqual({ deleted: 0 });
  });
});

describe("CLI permission probe history API (#525, Slice 7)", () => {
  const probeAt = (cli: CliPermissionCli, version: string, at: Date) => store().applyProbe({
    cli, status: "ok",
    capabilities: cli === "claude" ? opusCaps(version) : cli === "codex" ? gptCaps(version) : { version, flags: ["--sandbox"], accepts: [] },
  }, at);
  const probeRows = () => ctx.db.sqlite.prepare("SELECT * FROM cli_permission_probes ORDER BY id").all() as Record<string, unknown>[];

  it("lists the probe history newest first, clamps the limit, filters by CLI, stays read-only and never exposes raw output", async () => {
    expect(await ok("GET", "/api/cli-permissions/probes")).toEqual({ entries: [], limit: 50 });
    const base = Date.now();
    const auditBefore = ctx.db.listAudit({ limit: 500 }).length;
    for (let index = 0; index < 6; index++) {
      const cli: CliPermissionCli = index % 2 === 0 ? "claude" : "grok";
      probeAt(cli, cli === "claude" ? `2.1.19${index}` : `1.0.11${index}`, new Date(base + index * 1000));
    }
    // A probe answer carrying raw stdout/stderr/environment beside its capabilities leaves none of it in history.
    store().applyProbe({
      cli: "claude", status: "ok",
      capabilities: { version: "2.1.999", flags: [], accepts: [], stdout: "RAW-STDOUT-SECRET", stderr: "RAW-STDERR-SECRET", env: { API_TOKEN: "ENV-TOKEN-SECRET" } },
    } as never, new Date(base + 60_000));

    const all = await ok("GET", "/api/cli-permissions/probes");
    expect(all.limit).toBe(50);
    expect(all.entries.map(({ id }: { id: number }) => id)).toEqual([7, 6, 5, 4, 3, 2, 1]);
    expect(all.entries[0]).toMatchObject({ id: 7, cli: "claude", cliVersion: "2.1.999" });
    expect(Object.keys(all.entries[0]).sort()).toEqual(["capabilityFingerprint", "cli", "cliVersion", "id", "probedAt"]);
    const text = JSON.stringify(all);
    expect(text).not.toContain("RAW-STDOUT-SECRET");
    expect(text).not.toContain("RAW-STDERR-SECRET");
    expect(text).not.toContain("ENV-TOKEN-SECRET");
    expect(text).not.toContain("stdout");
    expect(text).not.toContain("stderr");

    const two = await ok("GET", "/api/cli-permissions/probes?limit=2");
    expect(two.limit).toBe(2);
    expect(two.entries.map(({ id }: { id: number }) => id)).toEqual([7, 6]);
    expect((await ok("GET", "/api/cli-permissions/probes?limit=999999")).limit).toBe(500);
    expect((await ok("GET", "/api/cli-permissions/probes?limit=0")).entries.map(({ id }: { id: number }) => id)).toEqual([7]);

    const grok = await ok("GET", "/api/cli-permissions/probes?cli=grok&limit=10");
    expect(grok.entries).toHaveLength(3);
    expect(grok.entries.every(({ cli }: { cli: string }) => cli === "grok")).toBe(true);
    expect(await ok("GET", "/api/cli-permissions/probes?cli=agy")).toEqual({ entries: [], limit: 50 });

    for (const query of ["limit=-1", "limit=abc", "limit=1.5", "cli=nope", "cli=%20"]) {
      expect((await call("GET", `/api/cli-permissions/probes?${query}`)).status, query).toBe(400);
    }

    // The probe history sits behind the daemon's local boundary: another website or another workspace is refused.
    expect((await call("GET", "/api/cli-permissions/probes", undefined, { Origin: "https://untrusted.example" })).status).toBe(403);
    expect((await call("GET", "/api/cli-permissions/probes", undefined, { "X-Solum-Workspace": "another-workspace" })).status).toBe(409);

    // Reading is read-only: no audit row was written, no probe recorded and no preset or consent changed.
    expect(ctx.db.listAudit({ limit: 500 }).length).toBe(auditBefore);
    expect(probeRows()).toHaveLength(7);
    expect(store().getPreset("claude")).toBe("manual");
    expect(store().listPresets().every(({ preset }) => preset === "manual")).toBe(true);
  });

  it("prunes old probe history only behind X-Solum-Request and the delete_record gate, keeping each CLI's latest row", async () => {
    const nowMs = Date.now(), DAY_MS = 86_400_000;
    const at = (daysAgo: number) => new Date(nowMs - daysAgo * DAY_MS);
    probeAt("claude", "2.1.190", at(200));
    probeAt("claude", "2.1.192", at(100));
    probeAt("claude", "2.1.197", at(10));
    probeAt("codex", "0.163.0", at(300)); // only row: newest for codex, so kept even though 300 days old
    probeAt("grok", "1.0.116", new Date(nowMs - 7_200_000));
    probeAt("claude", "2.1.198", new Date(nowMs - 3_600_000));
    store().acceptBypass({ cli: "claude", ...acceptBody("claude", "2.1.198") });

    // Without the header of the user's app nothing is removed.
    const refused = await call("POST", "/api/cli-permissions/probes/prune", {});
    expect(refused.status).toBe(403);
    expect(refused.data.error).toContain("X-Solum-Request: 1");
    expect(probeRows()).toHaveLength(6);

    // Bad bounds are refused with 400 and nothing is removed.
    for (const bad of [{ olderThanDays: "abc" }, { olderThanDays: -1 }, { olderThanDays: 1.5 }, { maxRows: true }, { maxRows: 2.5 }]) {
      expect((await call("POST", "/api/cli-permissions/probes/prune", bad, ASKED)).status, JSON.stringify(bad)).toBe(400);
    }
    expect(probeRows()).toHaveLength(6);

    // Another website and another workspace are refused even with the header.
    expect((await call("POST", "/api/cli-permissions/probes/prune", {}, { ...ASKED, Origin: "https://untrusted.example" })).status).toBe(403);
    expect((await call("POST", "/api/cli-permissions/probes/prune", {}, { ...ASKED, "X-Solum-Workspace": "another-workspace" })).status).toBe(409);
    expect(probeRows()).toHaveLength(6);

    // Defaults (90 days, 10,000 rows kept) remove only the two claude rows older than 90 days; only the count comes back.
    const pruned = await ok("POST", "/api/cli-permissions/probes/prune", undefined, ASKED);
    expect(pruned).toEqual({ deleted: 2 });
    expect(Object.keys(pruned)).toEqual(["deleted"]);
    expect(probeRows()).toHaveLength(4);
    expect((await ok("GET", "/api/cli-permissions/probes")).entries.map(({ cli, cliVersion }: { cli: string; cliVersion: string }) => `${cli}@${cliVersion}`))
      .toEqual(["claude@2.1.198", "grok@1.0.116", "codex@0.163.0", "claude@2.1.197"]);

    // The removal went through the user's own delete_record gate, with the bounds only — no version or row data.
    const gate = ctx.db.listAudit({ limit: 200 }).filter(({ action, provenance }) => action === "delete_record" && provenance === "user_direct");
    expect(gate).toHaveLength(1);
    expect(gate[0]).toMatchObject({ allowed: true, actor: "desktop_ui" });
    expect(gate[0]!.target).toContain("90 days");
    expect(gate[0]!.target).toContain("10000");
    const gateText = JSON.stringify(gate);
    expect(gateText).not.toContain("2.1.198");
    expect(gateText).not.toContain("0.163.0");

    // Pruning touches only the probe history: preset, Bypass consent, snapshot and the audit log stay.
    expect(store().getPreset("claude")).toBe("bypass");
    expect(store().getConsent("claude")).toMatchObject({ cliVersion: "2.1.198" });
    expect(store().getConsent("claude")).not.toHaveProperty("invalidatedAt");
    expect(store().getProbeSnapshot("claude")).toMatchObject({ cliVersion: "2.1.198" });
    expect(store().getProbeSnapshot("codex")).toMatchObject({ cliVersion: "0.163.0" });
    expect(auditRows()).toEqual([]);

    // olderThanDays 0 clamps up to 1 day: the two-hour-old grok row and each CLI's latest stay, the 10-day-old claude row goes.
    expect(await ok("POST", "/api/cli-permissions/probes/prune", { olderThanDays: 0, maxRows: 100 }, ASKED)).toEqual({ deleted: 1 });
    expect(probeRows()).toHaveLength(3);
    expect(await ok("POST", "/api/cli-permissions/probes/prune", { olderThanDays: 1, maxRows: 100 }, ASKED)).toEqual({ deleted: 0 });
  });

  it("serves the first GET on a legacy workspace without creating or migrating any schema", async () => {
    // No store has been constructed yet in this workspace: the table is still the pre-Slice-7 one-row-per-CLI shape.
    ctx.db.sqlite.exec("DROP TABLE IF EXISTS cli_permission_probes");
    ctx.db.sqlite.exec("CREATE TABLE cli_permission_probes (cli TEXT PRIMARY KEY, cli_version TEXT NOT NULL, capability_fingerprint TEXT NOT NULL, probed_at TEXT NOT NULL)");
    ctx.db.sqlite.prepare("INSERT INTO cli_permission_probes VALUES (?, ?, ?, ?)")
      .run("codex", "0.163.0", "legacy-fp", "2026-12-29T00:00:00.000Z");
    const columns = () => (ctx.db.sqlite.prepare("PRAGMA table_info(cli_permission_probes)").all() as { name: string }[]).map(({ name }) => name);
    const tables = () => (ctx.db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'cli_permission_probes%' ORDER BY name").all() as { name: string }[]).map(({ name }) => name);
    const count = () => Number((ctx.db.sqlite.prepare("SELECT COUNT(*) AS count FROM cli_permission_probes").get() as { count: number }).count);

    expect(columns()).toEqual(["cli", "cli_version", "capability_fingerprint", "probed_at"]);
    const listed = await ok("GET", "/api/cli-permissions/probes");
    expect(listed).toEqual({ entries: [{
      id: 1, cli: "codex", cliVersion: "0.163.0", capabilityFingerprint: "legacy-fp", probedAt: "2026-12-29T00:00:00.000Z",
    }], limit: 50 });

    // The read-only GET wrote nothing: the legacy table and its columns are untouched and no orphan was made.
    expect(columns()).toEqual(["cli", "cli_version", "capability_fingerprint", "probed_at"]);
    expect(tables()).toEqual(["cli_permission_probes"]);
    expect(count()).toBe(1);

    // The first write opens the store, which migrates the legacy snapshot atomically in place; the re-probe guard holds.
    const migrated = store();
    expect(columns()).toEqual(["id", "cli", "cli_version", "capability_fingerprint", "probed_at"]);
    expect(tables()).toEqual(["cli_permission_probes"]);
    expect(migrated.getProbeSnapshot("codex")).toMatchObject({ cliVersion: "0.163.0", capabilityFingerprint: "legacy-fp" });
    migrated.setPreset("codex", "auto");
    expect(migrated.applyProbe({ cli: "codex", status: "ok", capabilities: gptCaps("0.164.0") }))
      .toMatchObject({ invalidated: true, previousMode: "auto", currentMode: "manual", reason: "version_changed" });
  });

  it("lists a recoverable orphan probe snapshot read-only before any store open, without writing or dropping it", async () => {
    ctx.db.sqlite.exec("DROP TABLE IF EXISTS cli_permission_probes; DROP TABLE IF EXISTS cli_permission_probes_snapshot");
    ctx.db.sqlite.exec("CREATE TABLE cli_permission_probes (id INTEGER PRIMARY KEY, cli TEXT NOT NULL, cli_version TEXT NOT NULL, capability_fingerprint TEXT NOT NULL, probed_at TEXT NOT NULL)");
    ctx.db.sqlite.exec("CREATE TABLE cli_permission_probes_snapshot (cli TEXT PRIMARY KEY, cli_version TEXT NOT NULL, capability_fingerprint TEXT NOT NULL, probed_at TEXT NOT NULL)");
    ctx.db.sqlite.prepare("INSERT INTO cli_permission_probes_snapshot VALUES (?, ?, ?, ?)")
      .run("codex", "0.163.0", "legacy-fp", "2026-12-29T00:00:00.000Z");
    ctx.db.sqlite.prepare("INSERT INTO cli_permission_probes_snapshot VALUES (?, ?, ?, ?)")
      .run("claude", "2.1.197", "claude-fp", "2026-12-29T01:00:00.000Z");
    const tables = () => (ctx.db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'cli_permission_probes%' ORDER BY name").all() as { name: string }[]).map(({ name }) => name);
    const count = (table: string) => Number((ctx.db.sqlite.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count);

    const listed = await ok("GET", "/api/cli-permissions/probes");
    expect(listed).toEqual({ entries: [
      { id: 2, cli: "claude", cliVersion: "2.1.197", capabilityFingerprint: "claude-fp", probedAt: "2026-12-29T01:00:00.000Z" },
      { id: 1, cli: "codex", cliVersion: "0.163.0", capabilityFingerprint: "legacy-fp", probedAt: "2026-12-29T00:00:00.000Z" },
    ], limit: 50 });
    expect(await ok("GET", "/api/cli-permissions/probes?cli=codex&limit=5")).toEqual({ entries: [
      { id: 1, cli: "codex", cliVersion: "0.163.0", capabilityFingerprint: "legacy-fp", probedAt: "2026-12-29T00:00:00.000Z" },
    ], limit: 5 });

    // The read wrote nothing: the orphan is still there, the main table still empty, the schema untouched.
    expect(tables()).toEqual(["cli_permission_probes", "cli_permission_probes_snapshot"]);
    expect(count("cli_permission_probes")).toBe(0);
    expect(count("cli_permission_probes_snapshot")).toBe(2);

    // The first store open recovers the orphan in the same order and the re-probe guard holds.
    const recovered = store();
    expect(tables()).toEqual(["cli_permission_probes"]);
    expect(recovered.getProbeSnapshot("claude")).toMatchObject({ cliVersion: "2.1.197", capabilityFingerprint: "claude-fp" });
    recovered.setPreset("claude", "auto");
    expect(recovered.applyProbe({ cli: "claude", status: "ok", capabilities: { version: "2.1.198", flags: [], accepts: [] } }))
      .toMatchObject({ invalidated: true, previousMode: "auto", currentMode: "manual", reason: "version_changed" });
  });
});

describe("who can let a program do more, and for what (#525)", () => {
  const ways = [["PUT", "/api/cli-permissions/claude/preset", { preset: "auto" }], ["POST", "/api/cli-permissions/claude/accept-bypass", acceptBody("claude", "2.1.197")]] as const;

  it("is only the app of this workspace with its proof, and anybody may take it back", async () => {
    for (const [method, route, body] of ways) {
      expect((await call(method, route, body)).status, route).toBe(403);
      expect((await call(method, route, body, { ...ASKED, "X-Solum-Workspace": undefined })).status, route).toBe(403);
      expect((await call(method, route, body, { ...ASKED, "X-Solum-Workspace": "another-workspace" })).status, route).toBe(409);
    }
    // A daemon that nobody has started as the app has no such proof at all.
    const open = createSolumServer(ctx);
    await new Promise<void>((resolve) => open.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(open.address() as { port: number }).port}`, headers = { "Content-Type": "application/json", "X-Solum-Workspace": ctx.workspaceKey, ...ASKED };
    for (const [method, route, body] of ways) expect((await fetch(base + route, { method, headers, body: JSON.stringify(body) })).status, route).toBe(403);
    expect(store().getPreset("claude")).toBe("manual");
    expect(settingsChanges()).toEqual([]);
    store().setPreset("claude", "auto");
    expect((await fetch(`${base}/api/cli-permissions/claude/preset`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: '{"preset":"manual"}' })).status).toBe(200);
    expect(store().getPreset("claude")).toBe("manual");
    open.closeAllConnections();
    await new Promise((resolve) => open.close(resolve));
  });

  it("refuses what the installed version does not list, and what Solum could not make true", async () => {
    installed.claude!.accepts = ["plan"];
    const refused = await call("PUT", "/api/cli-permissions/claude/preset", { preset: "auto" }, ASKED);
    expect([refused.status, refused.data.error]).toEqual([400, "The help of the installed version does not list what this needs: auto"]);
    expect((await call("POST", "/api/cli-permissions/claude/accept-bypass", acceptBody("claude", "2.1.197"), ASKED)).status).toBe(400);
    // Grok CLI runs with all tools off, so only Manual is offered.
    expect((await call("PUT", "/api/cli-permissions/grok/preset", { preset: "auto" }, ASKED)).data.error).toContain("refuses it every tool");
    expect((await call("PUT", "/api/cli-permissions/agy/preset", { preset: "auto" }, ASKED)).data.error).toContain("could not be checked");
    expect(settingsChanges()).toEqual([]);
  });

  it("takes a yes only for the version that is there now, and not when the choice has changed meanwhile", async () => {
    installed.claude!.version = "2.1.198";
    expect((await call("POST", "/api/cli-permissions/claude/accept-bypass", acceptBody("claude", "2.1.197"), ASKED)).status).toBe(409);
    expect(store().getPreset("claude")).toBe("manual");
    store().setPreset("claude", "auto");
    const probe = ctx.cliProbe!;
    // Another window takes it back while the program is looked at.
    ctx.cliProbe = async (cli) => { store().setPreset("claude", "manual"); return probe(cli); };
    expect((await call("PUT", "/api/cli-permissions/claude/preset", { preset: "auto" }, ASKED)).status).toBe(409);
    expect(store().getPreset("claude")).toBe("manual");
  });

  it("says with a look at the program what can be chosen", async () => {
    const { results: [claude] } = await ok("POST", "/api/cli-permissions/probe", { agentId: "claude" });
    expect(claude.offers).toMatchObject({ auto: { can: true, allows: { shell: true } }, bypass: { can: true, capabilityFingerprint: fingerprint("claude", "2.1.197") } });
    const { results: [codex] } = await ok("POST", "/api/cli-permissions/probe", { agentId: "opencode" });
    expect(codex.offers).toMatchObject({ auto: { can: false, problem: { key: expect.any(String) } }, bypass: { can: false } });
  });

  it("is on the list of what is allowed, and taking it back there counts as well", async () => {
    const tables = () => ctx.db.sqlite.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name LIKE 'cli\\_%' ESCAPE '\\'").get()!.n;
    expect((await ok("GET", "/api/permissions")).permissions.some(({ kind }: { kind: string }) => kind === "cli")).toBe(false);
    expect(tables()).toBe(0);
    await ok("PUT", "/api/cli-permissions/claude/preset", { preset: "auto" });
    await ok("POST", "/api/cli-permissions/codex/accept-bypass", acceptBody("codex", "0.163.0"));
    const { permissions } = await ok("GET", "/api/permissions"), programs = permissions.filter(({ kind }: { kind: string }) => kind === "cli");
    expect(programs).toMatchObject([{ id: "cli:claude", name: "Claude Code", level: "on" }, { id: "cli:codex", name: "Codex", level: "free" }]);
    const taken = await ok("POST", "/api/permissions/revoke", { items: programs.map(({ id, revision }: { id: string; revision: string }) => ({ id, revision })) });
    expect(taken.failed).toEqual([]);
    expect([store().getPreset("claude"), store().getPreset("codex"), store().getConsent("codex")!.revokedAt]).toEqual(["manual", "manual", expect.any(String)]);
    const { entries } = await ok("GET", "/api/permissions/log");
    expect(entries.filter(({ subject }: { subject: string }) => subject === "cli:codex").map(({ event, level }: { event: string; level: string }) => [event, level])).toEqual([["revoked", "off"], ["granted", "free"]]);
  });
});
