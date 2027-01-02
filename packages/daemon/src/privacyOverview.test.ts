import { mkdir, mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Conversations, encryptBackups, privacySummaryLine, privacySummaryMarkdown, updateSettings, UsageLog, type PrivacySummary, type WorkspaceFilesystemKind } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { backupPlace } from "./privacyOverview.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

/** In every made-up name, path, address and text, so that one of them in the summary is found however it got there. */
const MARK = "zqxsecret";
let root: string, ctx: SolumContext, server: http.Server;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), `solum-${MARK}-`));
  const bin = path.join(root, "bin");
  await mkdir(bin);
  runnable(path.join(bin, "claude"), `#!${process.execPath}\nprocess.exit(1)\n`);
  vi.stubEnv("PATH", bin);
  vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
  ctx = await createSolumContext({ workspaceDir: path.join(root, "workspace"), port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true, maxRetries: 10 });
});

const ask = (headers: Record<string, string> = { "X-Solum-Request": "1" }) => fetch(`http://127.0.0.1:${ctx.port}/api/privacy-overview`, { headers });
async function overview(): Promise<PrivacySummary> {
  const response = await ask(), data = await response.json() as { summary: PrivacySummary; error?: string };
  expect(response.status, data.error).toBe(200);
  return data.summary;
}
const line = (summary: PrivacySummary, id: string) => summary.items.find((item) => item.id === id);

describe("the privacy overview", () => {
  it("needs the header, because it looks for programs on this computer", async () => {
    expect((await ask({})).status).toBe(403);
  });

  it("counts what is there and follows a changed setting at once", async () => {
    const before = await overview();
    expect(line(before, "local.records")!.params).toEqual({ count: ctx.db.sqlite.prepare("SELECT COUNT(*) AS n FROM records").get()!.n });
    expect(line(before, "local.memory-pages")!.params!.count).toBeGreaterThanOrEqual(0);
    expect(line(before, "local.database.size")!.params!.megabytes).toBeGreaterThan(0);
    // Solum cannot tell on Windows who may read a file, and says the worse of the two.
    expect(line(before, "local.database.plain")!.key).toBe(`local.database.not-encrypted-${process.platform === "win32" ? "shared" : "private"}`);
    expect(line(before, "can-leave.provider.claude")!.params).toEqual({ used: 0 });
    for (const id of ["codex", "opencode"]) expect(line(before, "can-leave.provider." + id)).toBeUndefined();
    expect(line(before, "can-leave.ollama")).toBeUndefined();
    expect(line(before, "can-leave.messengers")!.tag).toBe("local");
    expect(line(before, "can-leave.inbox")!.key).toBe("leaves.inbox.closed");

    updateSettings(ctx.db, { privacy: { sentRetentionDays: 12, gateStrictness: "strict", keepSentText: true }, models: { routingMode: "quota" } });
    for (const model of ["claude", "opencode/big-pickle"]) new UsageLog(ctx.db).record({
      at: new Date().toISOString(), model, task: "chat", reason: "", mode: "manual", inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, usageSource: "measured", durationMs: 1, status: "ok",
    } as unknown as Parameters<UsageLog["record"]>[0]);
    ctx.db.createRecord({ type: "event", title: "Meeting", properties: { kind: "meeting" }, provenance: "user_direct" });
    // A capture is a moment, in its own store (#957): it counts as a capture, not as a record of One DB.
    ctx.db.createRecord({ type: "capture", title: "Screen", provenance: "user_direct" });
    // Two chats of one messenger are one messenger.
    for (const id of ["a", "a2"]) ctx.db.sqlite.prepare("INSERT INTO channel_connections VALUES ('telegram', ?, ?, 1, 0, '', ?, ?, ?)").run(id, "b", "c", "d", "e");
    const after = await overview();
    expect(line(after, "local.records")!.params!.count).toBe(line(before, "local.records")!.params!.count! + 1);
    expect(line(after, "local.meetings")!.params!.count).toBe(line(before, "local.meetings")!.params!.count! + 1);
    expect(line(after, "local.captures")!.params!.count).toBe(line(before, "local.captures")!.params!.count! + 1);
    expect(line(after, "kept.requests")!.params).toEqual({ days: 12 });
    expect(line(after, "kept.exact-words")!.key).toBe("kept.exact-words.on");
    expect(line(after, "can-leave.gate")!.key).toBe("leaves.gate.strict");
    // Quota picks a model by itself too, so this must not read as if only the user picked one.
    expect(line(after, "can-leave.routing")!.key).toBe("leaves.routing.quota");
    expect(line(after, "can-leave.provider.claude")!.params).toEqual({ used: 1 });
    expect(line(after, "can-leave.provider.opencode")!.params).toEqual({ used: 1 });
    expect(line(after, "can-leave.messenger.telegram")!.tag).toBe("leaves");
  });

  it("says where backups go and whether they are encrypted", async () => {
    const folder = path.join(root, "backups");
    await mkdir(folder);
    updateSettings(ctx.db, { advanced: { backupDir: folder } });
    const plain = line(await overview(), "backups")!;
    expect(plain.key).toMatch(/not-encrypted$/);
    await encryptBackups(ctx.db, "a long enough passphrase", null);
    expect(line(await overview(), "backups")!.key).toBe(plain.key.replace("not-encrypted", "encrypted"));
  });

  it("does not call a backup folder local unless it is on the disk of the workspace", async () => {
    const as = (...kinds: WorkspaceFilesystemKind[]) => () => ({ kind: kinds.length > 1 ? kinds.shift()! : kinds[0]!, reason: "" });
    expect(backupPlace(root, root, as("local"))).toBe("this-computer");
    expect(backupPlace(root, root, as("network", "local"))).toBe("elsewhere");
    expect(backupPlace(root, root, as("synced", "local"))).toBe("elsewhere");
    expect(backupPlace(root, root, as("local", "network"))).toBe("unknown");
    expect(backupPlace(root, root, as("unknown", "local"))).toBe("unknown");
    expect(backupPlace(path.join(root, "gone"), root, as("local"))).toBe("unknown");
    // Another disk of this computer, such as one that can be unplugged.
    if (process.platform === "linux") expect(backupPlace("/proc", root, as("local"))).toBe("unknown");
  });

  it("names another computer for Ollama, also when nothing answers there", async () => {
    vi.stubEnv("OLLAMA_HOST", `http://${MARK}.invalid:11434`);
    const summary = await overview();
    expect(line(summary, "can-leave.ollama")!.key).toBe("leaves.ollama.other");
    expect(JSON.stringify(summary)).not.toContain(MARK);
    vi.stubEnv("OLLAMA_HOST", "http://[not an address");
    expect(line(await overview(), "can-leave.ollama")).toBeUndefined();
  });

  it("holds none of the user's words, names or paths, neither in the answer nor in the file", async () => {
    const { db } = ctx, say = (what: string) => `${what} ${MARK}`;
    const { id } = db.createRecord({ type: "note", title: say("Title"), body: say("Body"), tags: [MARK], provenance: "user_direct" });
    db.sqlite.prepare("INSERT INTO attachments (id, record_id, name, mime_type, size_bytes, relative_path, kind, uploaded_at) VALUES (?, ?, ?, ?, 5, ?, 'file', '2026-12-01T00:00:00Z')").run(`${MARK}-file`, id, `${MARK}.pdf`, `text/${MARK}`, `attachments/${MARK}`);
    new Conversations(db).add(undefined, { message: say("Asked"), reply: say("Answered"), modelUsed: `ollama/${MARK}`, onDevice: true, context: [], files: [] });
    await overview();
    db.sqlite.prepare("INSERT INTO mcp_servers (id, name, url, secrets, secret_file, enabled, tools, last_check) VALUES (?, ?, ?, ?, ?, 1, '[]', ?)")
      .run(MARK, MARK, `https://${MARK}.example/mcp`, "[]", MARK, JSON.stringify({ error: MARK }));
    db.sqlite.prepare("INSERT INTO channel_connections VALUES ('slack', ?, ?, 1, 0, '', ?, ?, ?)").run(MARK, MARK, MARK, MARK, MARK);
    updateSettings(db, { privacy: { excludeApps: [MARK] }, advanced: { backupDir: path.join(root, MARK) }, models: { defaultProvider: `ollama/${MARK}` } });
    const summary = await overview();
    expect(line(summary, "can-leave.mcp")!.params).toEqual({ servers: 1, programs: 0, remote: 1, ask: 0, free: 0 });
    expect(line(summary, "local.exclusions")!.params!.apps).toBe(1);
    expect(line(summary, "backups")!.group).toBe("can-leave");
    for (const text of [JSON.stringify(summary), ...(["en", "ko", "ja"] as const).flatMap((locale) => [privacySummaryMarkdown(summary, locale), ...summary.items.map((item) => privacySummaryLine(item, locale))])]) {
      expect(text).not.toContain(MARK);
      expect(text).not.toContain(root);
    }
  });

  it("leaves the number of memory pages out when the memory cannot be read", async () => {
    vi.spyOn(ctx.memoryHub.active, "status").mockRejectedValue(new Error(MARK));
    const summary = await overview();
    expect(line(summary, "local.memory-pages")).toBeUndefined();
    expect(line(summary, "local.records")).toBeDefined();
  });
});
