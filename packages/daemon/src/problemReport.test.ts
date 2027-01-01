import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Conversations, getSettings, Harness, McpServers, RecordTrash, RecordSearch, REPORT_PARTS, SavedViews, updateSettings, workspaceKey } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

/** In every made-up name, path, address and secret, so that one of them in a report is found however it got there. */
const MARK = "zqxsecret";
let root: string, ctx: SolumContext, server: http.Server;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), `solum-${MARK}-`));
  const bin = path.join(root, "bin");
  await mkdir(bin);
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

async function ask(body: unknown, headers: Record<string, string> = { "X-Solum-Request": "1" }) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api/problem-report`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { status: response.status, data: await response.json() as { report: string; error?: string } };
}
const report = async (description = "", parts: readonly string[] = REPORT_PARTS) => {
  const { status, data } = await ask({ description, parts });
  expect(status, data.error).toBe(200);
  return data.report;
};
const failed = (type: string, status = "error") => ctx.db.sqlite.prepare("INSERT INTO scheduler_runs (id, job_id, job_name, job_type, owner, started_at, finished_at, status, summary, metrics) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
  .run(crypto.randomUUID(), `${MARK}-job`, `${MARK} job`, type, "solum_daemon", "2026-12-01T00:00:00Z", "2026-12-01T00:00:01Z", status, `Could not open /Users/${MARK}/notes`, "{}");

/** All kinds of things that a user has, each with the mark. */
async function fill() {
  const { db } = ctx, say = (what: string) => `${what} ${MARK}`;
  const { id } = db.createRecord({ type: "note", title: say("Title"), body: `me@${MARK}.example sk-ant-${MARK}000000000000`, tags: [MARK], properties: { [MARK]: MARK }, provenance: "user_direct" });
  db.sqlite.prepare("INSERT INTO attachments (id, record_id, name, mime_type, size_bytes, relative_path, kind, uploaded_at) VALUES (?, ?, ?, ?, 5, ?, 'file', '2026-12-01T00:00:00Z')").run(`${MARK}-file`, id, `${MARK}.pdf`, `text/${MARK}`, `attachments/${MARK}`);
  db.sqlite.prepare("INSERT INTO channel_connections VALUES ('telegram', ?, ?, 1, 0, '', ?, ?, ?)").run(MARK, MARK, `https://${MARK}.example`, MARK, MARK);
  new RecordTrash(db).put(db.createRecord({ type: "task", title: say("Deleted"), provenance: "user_direct" }).id, MARK);
  new Conversations(db).add(undefined, { message: say("Asked"), reply: say("Answered"), modelUsed: `ollama/${MARK}`, onDevice: true, context: [], files: [] });
  new SavedViews(db).create(say("View"), { mode: "Table", text: MARK, tags: [MARK] });
  new Harness(db).save("claude", say("Rule"));
  new McpServers(db);
  db.sqlite.prepare("INSERT INTO mcp_servers (id, name, url, secrets, secret_file, enabled, tools, last_check) VALUES (?, ?, ?, ?, ?, 1, '[]', ?)")
    .run(MARK, MARK, `https://${MARK}.example/mcp`, JSON.stringify([MARK]), MARK, JSON.stringify({ error: MARK }));
  new RecordSearch(db).save(MARK, {}, []);
  db.sqlite.prepare("UPDATE scheduler_jobs SET name = ?, description = ?, last_summary = ?").run(say("Job"), say("What it does"), say("What went wrong"));
  db.recordAudit({ allowed: false, reason: say("Reason"), provenance: "web", action: "send_email", target: `${MARK}@example.com`, actor: MARK, checkedAt: "2026-12-01T00:00:00Z" });
  updateSettings(db, {
    models: { defaultProvider: `ollama/${MARK}`, providerPriority: [MARK, "claude"], taskOverrides: { chat: MARK }, tokenLimits: { [MARK]: 987_654_321 }, monthlyBudgetUsd: 4242.42 },
    memory: { embeddingModel: MARK }, scheduler: { timeZone: "Pacific/Chatham" }, advanced: { backupDir: `/Users/${MARK}/backups`, trashRetentionDays: 31_337 },
    privacy: { excludeApps: [say("App")], excludeNotificationApps: [MARK], excludeNotificationKeywords: [MARK] },
    general: { quickCaptureShortcut: "Control+Alt+F19", language: "ko" },
  });
  // What this version does not understand, and names that Solum itself would never write.
  db.setSetting("general.defaultLandingView", MARK);
  db.setSetting("memory.connectedDirs", { "memory-forest": `/Volumes/${MARK}` });
  db.setSetting("memory.plugins", { [MARK]: `/Users/${MARK}/plugin` });
  db.setSetting("memory.activeSystem", `custom:${MARK}`);
  failed("backup"); failed("backup", "ok"); failed(MARK); failed("custom");
  // Logs that something else has written into.
  await mkdir(path.join(ctx.workspaceDir, "recovery"), { recursive: true });
  const entry = { at: "2026-12-01T00:00:00.000Z", kind: "TypeError", code: "ENOENT", place: "core/dist/db/oneDb.js:1:2", version: "0.1.0", message: MARK };
  await writeFile(path.join(ctx.workspaceDir, "recovery", "errors.jsonl"), [{ ...entry, count: 2 }, { ...entry, count: 1, from: "app", place: "HomeView" }, { ...entry, count: 1, kind: `Of ${MARK}` }, { ...entry, count: 1, place: `/Users/${MARK}:1:2` }].map((line) => JSON.stringify(line)).join("\n"));
  await writeFile(path.join(ctx.workspaceDir, "recovery", "crashes.jsonl"), JSON.stringify({ at: entry.at, kind: "unclean_stop", title: MARK, reason: { ...entry, code: MARK } }) + "\n");
  // An installed command that says more than it should.
  runnable(path.join(root, "bin", "codex"), `#!${process.execPath}\nconsole.log("signed in as ${MARK}@example.com"); console.error("token ${MARK}"); process.exitCode = 3;\n`);
  return id;
}

/** Every line that a report can have, apart from what the user wrote. A new kind of line has to be allowed here first. */
const ALLOWED = [
  /^$/, /^Solum problem report, made on \d{4}-\d\d-\d\dT\d\d:\d\dZ$/, /^What happened$/, /^\(nothing written\)$/,
  /^(Versions and system|Setup health, as solum doctor gives it|Counts|Settings|Failed jobs, by kind|Stops and errors of Solum itself)$/,
  /^(Solum|Node\.js|SQLite): \d+(\.\d+)*$/, /^System: [a-z0-9]+ [\d.]+, [a-z0-9]+$/,
  /^(PASS|WARN|FAIL) +(node|workspace|database|port|scheduler|embedding|memory|config|cli|disk)(\.(permissions|integrity|space|filesystem|runtime|active|memory-forest|llm-wiki|plugin\.\d+|codex|claude|grok|agy|cursor-agent|opencode|general\.defaultLandingView))?: [A-Z][\w ,.;'()/-]+$/,
  /^ {5}cli\.(codex|claude|grok|agy|cursor-agent|opencode): (the chosen program is gone from|(used|chosen|another one), (an unknown program|Claude Code|Codex|Grok Build|Antigravity CLI|Cursor CLI|OpenCode)( [\d.]+(-(alpha|beta|rc)(\.\d+)?)?)?, in) (~\/(\.local|\.grok|\.cargo|\.bun|\.volta)\/bin|\/opt\/homebrew\/bin|\/usr\/local\/bin|another folder)$/,
  /^Records, (task|event|note|project|artifact|capture|dashboard): \d+$/, /^[A-Z][A-Za-z ]+: \d+$/, /^Size of the database: \d+ MB$/,
  /^[a-z]+\.[A-Za-z]+: (true|false|\(default\)|\(changed\)|\(not set\)|[A-Za-z][A-Za-z -]*)$/,
  /^(brief|nightly_maintenance|retrieval_eval|answer_eval|benchmark_eval|backup|reprise_sync|custom): \d+ of the last \d+ runs failed, and the last one (failed too|worked)$/,
  /^No job failed in its last \d+ runs\.$/,
  /^Safe mode: (on|off)$/, /^No stop without a clean end and no error is in the logs\.$/,
  /^Stopped without a clean end: \d{4}-\d\d-\d\dT\d\d:\d\dZ, (for a reason that Solum could not note|[A-Z]\w+( [A-Z_\d]+)? at [\w./-]+(:\d+){0,2}, version \d+\.\d+\.\d+)$/,
  /^Error( that ended it| in the window)?: [A-Z]\w+( [A-Z_\d]+)? at [\w./-]+(:\d+){0,2}, version \d+\.\d+\.\d+, \d+ times, last \d{4}-\d\d-\d\dT\d\d:\d\dZ$/,
];

describe("the report about a problem", () => {
  it("holds nothing that the user typed, named or stored, and nothing that a program said", async () => {
    const id = await fill();
    // A generic CI username such as "agent" can occur in legitimate fixed report
    // text. Use a distinctive synthetic identity and retain the exact line allowlist.
    const user = os.userInfo();
    const identity = vi.spyOn(os, "userInfo").mockReturnValue({...user, username: MARK+"-username"});
    try {
      const text = await report();
      expect(text.toLowerCase()).not.toContain(MARK);
      for (const secret of [root, os.homedir(), os.hostname(), os.userInfo().username, id, workspaceKey(ctx.db), ctx.workspaceKey, "987654321", "4242", "31337", "31_337", "Chatham", "F19", "@", "/Users", "/Volumes"]) {
        expect(text, secret).not.toContain(secret);
      }
      expect(text.trimEnd().split("\n").filter((line) => !ALLOWED.some((form) => form.test(line)))).toEqual([]);
    } finally { identity.mockRestore(); }
  });

  it("says what helps: versions, setup, counts, choices and kinds of failed jobs", async () => {
    await fill();
    const lines = (await report()).split("\n");
    expect(lines).toEqual(expect.arrayContaining([
      "Solum: 0.1.0", `Node.js: ${process.versions.node}`, "Records in the trash: 1", "Chats: 1", "Messages in chats: 1", "MCP servers: 1", "Connected chats of messengers: 1", "Attached files: 1", "Saved versions of rules: 1",
      "general.language: ko", "general.quickCaptureShortcut: (changed)", "general.globalShortcut: (default)", "models.routingMode: manual",
      "models.defaultProvider: (changed)", "models.tokenLimits: (changed)", "memory.activeSystem: (changed)", "scheduler.timeZone: (changed)", "advanced.dataRetentionDays: (default)", "appearance.captionSpoken: (not set)",
      "backup: 1 of the last 2 runs failed, and the last one worked", "custom: 1 of the last 1 runs failed, and the last one failed too",
      "FAIL memory.plugin.1: Registered plugin folder, manifest or entry file is unavailable or invalid. Check it in Memory settings.",
      "Safe mode: off", "Stopped without a clean end: 2026-12-01T00:00Z, TypeError at core/dist/db/oneDb.js:1:2, version 0.1.0",
      "Error: TypeError ENOENT at core/dist/db/oneDb.js:1:2, version 0.1.0, 2 times, last 2026-12-01T00:00Z", "Error in the window: TypeError ENOENT at HomeView, version 0.1.0, 1 times, last 2026-12-01T00:00Z",
      "WARN cli.codex: CLI could not confirm sign-in. Check its version and status in your terminal.",
    ]));
    // Each setting once, so that none is left out in silence.
    const settings = Object.entries(getSettings(ctx.db)).flatMap(([section, fields]) => Object.keys(fields).map((field) => `${section}.${field}`));
    expect(lines.filter((line) => /^[a-z]+\.[A-Za-z]+: /.test(line)).map((line) => line.split(":")[0])).toEqual(settings);
  });

  it("shows a name that every Solum has, and no other one", async () => {
    updateSettings(ctx.db, { models: { defaultProvider: "claude" } });
    expect(await report("", ["settings"])).toContain("\nmodels.defaultProvider: claude\n");
    expect(await report("", ["settings"])).toContain("\nmemory.activeSystem: memory-forest\n");
  });

  it("has only the parts that were chosen, and names the others", async () => {
    const started = path.join(root, "started");
    runnable(path.join(root, "bin", "codex"), `#!${process.execPath}\nrequire("node:fs").appendFileSync(${JSON.stringify(started)}, process.argv.slice(2).join(" ") + "\\n");`);
    const text = await report("It stopped.", ["counts"]);
    expect(text).toMatch(/^Solum problem report, made on [\dT:Z-]+\n\nWhat happened\nIt stopped\.\n\nCounts\nRecords, task: \d+\n/);
    expect(text).toMatch(/\n\nLeft out by the user\nVersions and system\nSetup health, as solum doctor gives it\nSettings\nFailed jobs, by kind\nStops and errors of Solum itself\n$/);
    expect(text).not.toMatch(/Node\.js|general\.language|PASS/);
    // Without the setup, no program is asked anything. With it, only for its version and its account.
    expect(await readFile(started, "utf8").catch(() => "")).toBe("");
    await report("", ["setup"]);
    expect((await readFile(started, "utf8")).trim().split("\n")).toEqual(["--version", "login status"]);
  });

  it("says where programs are only as far as every computer has that folder, and no name in a version", async () => {
    const home = path.join(root, "home", MARK), put = async (folder: string, says: string) => { await mkdir(folder, { recursive: true }); runnable(path.join(folder, "codex"), `#!${process.execPath}\nconsole.log(${JSON.stringify(says)})\n`); return folder; };
    vi.spyOn(os, "homedir").mockReturnValue(home); vi.stubEnv("HOME", home); vi.stubEnv("USERPROFILE", home);
    try {
      vi.stubEnv("PATH", [await put(path.join(home, ".local/bin"), "codex-cli 0.163.0-beta.2"), await put(path.join(home, MARK, "bin"), `codex-cli 0.150.0-${MARK}`), await put(path.join(root, "other"), `${MARK} 1`)].join(path.delimiter));
      const text = await report("", ["setup"]);
      expect(text.split("\n").filter((line) => line.startsWith("     "))).toEqual([
        "     cli.codex: used, Codex 0.163.0-beta.2, in ~/.local/bin", "     cli.codex: another one, Codex 0.150.0, in another folder", "     cli.codex: another one, an unknown program, in another folder",
      ]);
      expect(text).not.toContain(MARK);
      expect(text).not.toContain(home);
    } finally { vi.restoreAllMocks(); }
  });

  it("holds the words of the user as they are, and a text that a file can hold", async () => {
    const words = "  첫 줄 “인용” 🌲\n\tSettings\n$&  ";
    expect(await report(words, [])).toContain(`\n\nWhat happened\n${words}\n\n`);
    const text = await report("half \ud83c of one", []);
    expect(Buffer.from(text).toString()).toBe(text);
    expect(text).toContain("half \ufffd of one");
  });

  it("is not kept anywhere", async () => {
    const before = ctx.db.listAudit({ limit: 100 }).length;
    await report(`What ${MARK} wrote`);
    ctx.db.sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    for (const entry of await readdir(ctx.workspaceDir, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) expect((await readFile(path.join(entry.parentPath, entry.name))).includes(`What ${MARK} wrote`), entry.name).toBe(false);
    }
    expect(ctx.db.listAudit({ limit: 100 })).toHaveLength(before);
  });

  it("has the other parts when one cannot be read, and not why", async () => {
    ctx.db.sqlite.exec(`ALTER TABLE scheduler_runs RENAME TO ${MARK}`);
    const text = await report();
    expect(text).toContain("Failed jobs, by kind\n(Solum could not read this)\n");
    expect(text).toContain("Node.js: ");
    expect(text).not.toContain(MARK);
  });

  it("is made only for the app, and refuses a part that it does not know", async () => {
    expect((await ask({ parts: [] }, {})).status).toBe(403);
    expect((await ask({ parts: [] }, { "X-Solum-Request": "1", Origin: "https://untrusted.example" })).status).toBe(403);
    expect((await ask({ parts: [] }, { "X-Solum-Request": "1", "X-Solum-Workspace": "another" })).status).toBe(409);
    expect(await ask({ parts: ["logs"] })).toMatchObject({ status: 400, data: { error: "parts must be some of: system, setup, counts, settings, jobs, stops." } });
    expect((await ask({ description: 1 })).status).toBe(400);
  });
});
