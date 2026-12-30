import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  bypassCapabilityFingerprint, CLI_BYPASS_TERMS_VERSION, CLI_PERMISSION_CLIS, CLI_PERMISSION_MAP, CliPermissionStore,
  type CliPermissionCli, type CliPresetMapping, type CliProbeOutcome,
} from "@solum/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { probeCliPermissions } from "./cliPermissions.js";

let workspaceDir: string, bin: string;
let ctx: SolumContext;
let server: http.Server;

const EMPTY: CliProbeOutcome["capabilities"] = { version: null, flags: [], accepts: [] };
const outcome = (cli: CliPermissionCli, status: CliProbeOutcome["status"], capabilities: CliProbeOutcome["capabilities"] = EMPTY): CliProbeOutcome => ({ cli, status, capabilities });

beforeEach(async () => {
  workspaceDir = mkdtempSync(path.join(os.tmpdir(), "solum-cli-permission-probe-api-"));
  bin = path.join(workspaceDir, "bin");
  mkdirSync(bin);
  ctx = await createSolumContext({ workspaceDir, port: 0, cliPlace: { home: workspaceDir, env: { PATH: bin } } });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  rmSync(workspaceDir, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : undefined };
}
const ASKED = { "X-Solum-Request": "1" };
async function ok(method: string, route: string, body?: unknown, headers: Record<string, string> = {}) {
  const { status, data } = await call(method, route, body, headers);
  expect(status, JSON.stringify(data)).toBe(200);
  return data;
}
const probe = (body: unknown = {}) => ok("POST", "/api/cli-permissions/probe", body, ASKED);
const store = () => new CliPermissionStore(ctx.db);
const entryOf = (answer: { results: { agentId: string }[] }, agentId: string) => answer.results.find((entry) => entry.agentId === agentId) as Record<string, unknown>;

const script = (name: string, body: string) => {
  const file = path.join(bin, name);
  writeFileSync(file, body);
  chmodSync(file, 0o755);
};

const claudeAuto = (version: string) => ({ version, flags: ["--permission-mode"], accepts: ["auto"] });
const claudeBypass = (version: string) => ({ version, flags: ["--permission-mode"], accepts: ["bypassPermissions"] });
const grokAuto = (version: string) => ({ version, flags: ["--permission-mode", "--sandbox"], accepts: ["auto", "workspace"] });
const bypassArgs = (cli: CliPermissionCli): readonly string[] => {
  const mapping = CLI_PERMISSION_MAP[cli].bypass;
  if (!mapping.supported) throw new Error(`${cli} has no Bypass mapping`);
  return (mapping as Extract<CliPresetMapping, { supported: true }>).args;
};
const acceptBody = (cli: CliPermissionCli, version: string) => ({
  cliVersion: version, capabilityFingerprint: bypassCapabilityFingerprint(cli, version, bypassArgs(cli)),
  termsVersion: CLI_BYPASS_TERMS_VERSION, affirmative: true,
});

describe("CLI permission re-probe API (#525, Slice 5)", () => {
  it("requires the X-Solum-Request header and refuses an unknown or malformed agentId with 400", async () => {
    expect((await call("POST", "/api/cli-permissions/probe", {})).status).toBe(403);
    for (const body of [{ agentId: "mystery" }, { agentId: "constructor" }, { agentId: "" }, { agentId: "   " }, { agentId: 7 }, { agentId: ["claude"] }, { agentId: {} }]) {
      const answer = await call("POST", "/api/cli-permissions/probe", body, ASKED);
      expect(answer.status, JSON.stringify(body)).toBe(400);
    }
    for (const cli of CLI_PERMISSION_CLIS) {
      expect(store().getPreset(cli)).toBe("manual");
      expect(store().getProbeSnapshot(cli)).toBeUndefined();
    }
  });

  it("probes every supported CLI when no agentId is given, using the installed CLIs on PATH", async () => {
    script("claude", `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "2.1.197 (Claude Code)"
  exit 0
fi
echo "Usage: claude [options]"
echo ""
echo "Options:"
echo ' --permission-mode <mode> Permission mode (choices: "acceptEdits", "auto", "bypassPermissions", "default", "dontAsk", "plan")'
`);
    script("codex", "#!/bin/sh\necho 'codex-cli 0.163.0'\n");
    script("grok", "#!/bin/sh\nexit 2\n");
    // agy and opencode are not installed.

    const answer = await probe({});
    expect(answer.results.map(({ agentId }: { agentId: string }) => agentId)).toEqual([...CLI_PERMISSION_CLIS]);
    expect(entryOf(answer, "claude")).toMatchObject({
      status: "ok", version: "2.1.197", invalidated: false, previousMode: "manual", currentMode: "manual",
      capabilities: { flags: ["--permission-mode"], accepts: ["acceptEdits", "auto", "bypassPermissions", "default", "dontAsk", "plan"] },
    });
    expect(entryOf(answer, "codex")).toMatchObject({
      status: "ok", version: "0.163.0", invalidated: false, previousMode: "manual", currentMode: "manual",
      capabilities: { flags: [], accepts: [] },
    });
    for (const missing of ["agy", "opencode"]) {
      expect(entryOf(answer, missing)).toMatchObject({
        status: "missing", version: null, capabilities: { flags: [], accepts: [] }, invalidated: false, previousMode: "manual", currentMode: "manual",
      });
    }
    expect(entryOf(answer, "grok")).toMatchObject({
      status: "probe_failed", version: null, capabilities: { flags: [], accepts: [] }, invalidated: false, currentMode: "manual",
    });
    expect(store().getProbeSnapshot("claude")).toMatchObject({ cliVersion: "2.1.197" });
    expect(store().getProbeSnapshot("agy")).toBeUndefined();

    // One agentId measures only that CLI.
    const one = await probe({ agentId: "claude" });
    expect(one.results).toHaveLength(1);
    expect(one.results[0]).toMatchObject({ agentId: "claude", status: "ok", version: "2.1.197" });
  });

  it("moves an Auto preset to Manual when the re-probe finds a new CLI version or a changed capability set", async () => {
    let next: CliProbeOutcome = outcome("claude", "ok", claudeAuto("2.1.197"));
    ctx.cliProbe = async () => next;

    await ok("PUT", "/api/cli-permissions/claude/preset", { preset: "auto" });
    const first = await probe({ agentId: "claude" });
    expect(first.results[0]).toMatchObject({
      agentId: "claude", status: "ok", version: "2.1.197", invalidated: false, previousMode: "auto", currentMode: "auto",
      capabilities: { flags: ["--permission-mode"], accepts: ["auto"] },
    });
    expect(store().getPreset("claude")).toBe("auto");
    expect((await probe({ agentId: "claude" })).results[0]).toMatchObject({ invalidated: false, currentMode: "auto" });

    next = outcome("claude", "ok", claudeAuto("2.1.198"));
    const versionChanged = await probe({ agentId: "claude" });
    expect(versionChanged.results[0]).toMatchObject({
      agentId: "claude", status: "ok", version: "2.1.198", invalidated: true, previousMode: "auto", currentMode: "manual", reason: "version_changed",
    });
    expect(store().getPreset("claude")).toBe("manual");
    expect((await ok("GET", "/api/cli-permissions")).clis.find(({ cli }: { cli: string }) => cli === "claude").preset).toBe("manual");

    // A changed capability set at the same version is a change too.
    let grok: CliProbeOutcome = outcome("grok", "ok", grokAuto("1.0.116"));
    ctx.cliProbe = async (cli) => (cli === "grok" ? grok : outcome(cli, "missing"));
    await ok("PUT", "/api/cli-permissions/grok/preset", { preset: "auto" });
    expect((await probe({ agentId: "grok" })).results[0]).toMatchObject({ invalidated: false, currentMode: "auto" });
    grok = outcome("grok", "ok", { version: "1.0.116", flags: ["--permission-mode", "--sandbox"], accepts: ["auto"] });
    expect((await probe({ agentId: "grok" })).results[0]).toMatchObject({
      invalidated: true, previousMode: "auto", currentMode: "manual", reason: "capability_changed", version: "1.0.116",
    });
    expect(store().getPreset("grok")).toBe("manual");
  });

  it("invalidates a Bypass consent on a new CLI version and leaves every CLI on Manual", async () => {
    await ok("POST", "/api/cli-permissions/claude/accept-bypass", acceptBody("claude", "2.1.197"));
    let next: CliProbeOutcome = outcome("claude", "ok", claudeBypass("2.1.197"));
    ctx.cliProbe = async () => next;

    expect((await probe({ agentId: "claude" })).results[0]).toMatchObject({
      invalidated: false, previousMode: "bypass", currentMode: "bypass", version: "2.1.197",
    });
    expect(store().getPreset("claude")).toBe("bypass");

    next = outcome("claude", "ok", claudeBypass("2.1.198"));
    const answer = await probe({ agentId: "claude" });
    expect(answer.results[0]).toMatchObject({
      agentId: "claude", status: "ok", version: "2.1.198", invalidated: true, previousMode: "bypass", currentMode: "manual", reason: "version_changed",
    });
    expect(store().getPreset("claude")).toBe("manual");
    expect(store().getConsent("claude")).toMatchObject({ invalidatedReason: "version_changed" });
    const status = await ok("GET", "/api/cli-permissions");
    expect(status.clis.find(({ cli }: { cli: string }) => cli === "claude")).toMatchObject({ preset: "manual", consentStatus: "version_changed" });
    expect(store().bypassConsentStatus("claude", claudeBypass("2.1.197"))).toEqual({ ok: false, status: "version_changed" });
  });

  it("fails closed to Manual on a missing CLI, a failed probe or a throwing runner, without a 500", async () => {
    await ok("PUT", "/api/cli-permissions/codex/preset", { preset: "auto" });
    ctx.cliProbe = async () => outcome("codex", "missing");
    const missing = await probe({ agentId: "codex" });
    expect(missing.results[0]).toMatchObject({
      agentId: "codex", status: "missing", version: null, capabilities: { flags: [], accepts: [] },
      invalidated: true, previousMode: "auto", currentMode: "manual", reason: "missing",
    });
    expect(store().getPreset("codex")).toBe("manual");

    await ok("PUT", "/api/cli-permissions/grok/preset", { preset: "auto" });
    ctx.cliProbe = async () => outcome("grok", "probe_failed");
    expect((await probe({ agentId: "grok" })).results[0]).toMatchObject({
      agentId: "grok", status: "probe_failed", invalidated: true, previousMode: "auto", currentMode: "manual", reason: "probe_failed",
    });
    expect(store().getPreset("grok")).toBe("manual");

    // A runner that throws (or answers for another CLI) is a failed probe, not an internal error.
    await ok("PUT", "/api/cli-permissions/agy/preset", { preset: "auto" });
    ctx.cliProbe = async () => { throw new Error("spawn blew up SECRET-ERROR-TEXT"); };
    const thrown = await probe({ agentId: "agy" });
    expect(thrown.results[0]).toMatchObject({ agentId: "agy", status: "probe_failed", invalidated: true, previousMode: "auto", currentMode: "manual" });
    expect(JSON.stringify(thrown)).not.toContain("SECRET-ERROR-TEXT");
    expect(store().getPreset("agy")).toBe("manual");

    ctx.cliProbe = async () => outcome("claude", "ok", claudeAuto("2.1.197"));
    const wrongCli = await probe({ agentId: "opencode" });
    expect(wrongCli.results[0]).toMatchObject({ agentId: "opencode", status: "probe_failed" });
  });

  it("does not apply an aborted, replaced-workspace or superseded capability check", async () => {
    const saved = store(); saved.setPreset("claude","auto");
    const body={agentId:"claude"}, controller=new AbortController();
    ctx.cliProbe=async()=>outcome("claude","probe_failed");
    const aborted=probeCliPermissions({ctx,params:[],query:{},body,asked:true,signal:controller.signal,workspaceSeen:ctx.workspaceKey});
    controller.abort(); await expect(aborted).rejects.toMatchObject({name:"AbortError"});
    expect(saved.getPreset("claude")).toBe("auto");expect(saved.listProbes()).toEqual([]);
    const replaced={...ctx};
    const stale=probeCliPermissions({ctx:replaced,params:[],query:{},body,asked:true,workspaceSeen:ctx.workspaceKey});
    replaced.workspaceKey="other";await expect(stale).rejects.toMatchObject({status:409});
    expect(saved.getPreset("claude")).toBe("auto");expect(saved.listProbes()).toEqual([]);
    let release!: (value:CliProbeOutcome)=>void;
    ctx.cliProbe=()=>new Promise(resolve=>{release=resolve});
    const old=probeCliPermissions({ctx,params:[],query:{},body,asked:true});
    await Promise.resolve();
    ctx.cliProbe=async()=>outcome("claude","ok",claudeAuto("2.1.197"));
    const latest=await probeCliPermissions({ctx,params:[],query:{},body,asked:true});
    expect(latest.results[0]).toMatchObject({version:"2.1.197",currentMode:"auto"});
    release(outcome("claude","missing"));await expect(old).rejects.toMatchObject({status:409});
    expect(saved.getPreset("claude")).toBe("auto");expect(saved.listProbes()).toHaveLength(1);
  });

  it("answers a real CLI timeout with 200 and probe_failed, and never leaks raw output, stderr or tokens", async () => {
    script("claude", "#!/bin/sh\n/bin/sleep 10\n");
    const signalToken = "SECRET-PROBE-TOKEN-0123456789";
    const started = Date.now();
    const timedOut = await probe({ agentId: "claude", prompt: "private prompt", token: signalToken });
    expect(timedOut.results[0]).toMatchObject({
      agentId: "claude", status: "probe_failed", version: null, capabilities: { flags: [], accepts: [] }, invalidated: false, currentMode: "manual",
    });
    expect(Date.now() - started).toBeGreaterThanOrEqual(2_000);
    expect(JSON.stringify(timedOut)).not.toContain(signalToken);
    expect(JSON.stringify(timedOut)).not.toContain("private prompt");
    expect(ctx.db.listAudit({ limit: 50 }).some(({ target }) => target.includes(signalToken))).toBe(false);
  }, 15_000);

  it("returns only parsed capabilities from a fake CLI that prints a token on stderr and in its help text", async () => {
    script("claude", `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "2.1.197 (Claude Code)"
  echo "SECRET-STDERR-TOKEN" >&2
  exit 0
fi
echo "Usage: claude [options] SECRET-HELP-BODY"
echo ""
echo "Options:"
echo ' --permission-mode <mode> SECRET-HELP-TOKEN (choices: "auto", "bypassPermissions", "default")'
`);
    const answer = await probe({ agentId: "claude" });
    expect(answer.results[0]).toMatchObject({
      agentId: "claude", status: "ok", version: "2.1.197", capabilities: { flags: ["--permission-mode"], accepts: ["auto", "bypassPermissions", "default"] },
    });
    const text = JSON.stringify(answer);
    expect(text).not.toContain("SECRET-STDERR-TOKEN");
    expect(text).not.toContain("SECRET-HELP-BODY");
    expect(text).not.toContain("SECRET-HELP-TOKEN");
    expect(text).not.toContain("Usage: claude");
    // A probe never writes a settings_change audit entry: it is a measurement, not a user's preset choice.
    expect(ctx.db.listAudit({ limit: 50 }).filter(({ action }) => action === "settings_change")).toEqual([]);
  });
});
