import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { DEFAULT_EXCLUSION_RULES as rules } from "../security/ingestFilter.js";
import { RepriseCaptureController, type CapturePreflight } from "./repriseCapture.js";
import { migrateRepriseExport } from "./repriseMigration.js";

let dir: string;
let db: OneDb;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-reprise-"));
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function jsonl(...lines: unknown[]): string {
  const path = join(dir, "export.jsonl");
  writeFileSync(path, lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n"));
  return path;
}

function sqlite(sql: string): string {
  const path = join(dir, "export.db");
  const source = new DatabaseSync(path);
  source.exec(sql);
  source.close();
  return path;
}

const allText = () => JSON.stringify(db.listRecords());

describe("JSONL migration", () => {
  it("imports allowed captures as ocr and never stores or indexes excluded ones", async () => {
    const onMemoryIndex = vi.fn(async () => {});
    const sourcePath = jsonl(
      { id: 1, app_name: "Editor", window_title: "Plan", ocr_text: "Ship docs", captured_at: "2030-01-02T03:04:05Z" },
      { id: 2, app_name: "1Password", window_title: "Vault", ocr_text: "TOP-SECRET" },
      { id: 3, app_name: "Meetings", transcript: "Hello all", captured_at: 1893553445 },
    );
    const report = await migrateRepriseExport({ sourcePath, db, rules, onMemoryIndex });

    expect(report).toEqual({
      sourcePath,
      scanned: 3,
      imported: 2,
      filteredByExcludeApps: 1,
      indexedInMemory: 2,
      errors: [],
    });
    const records = db.listRecords();
    expect(records).toHaveLength(2);
    expect(records.every((r) => r.type === "capture" && r.provenance === "ocr")).toBe(true);
    expect(records.find((r) => r.title === "Plan")).toMatchObject({
      body: "Ship docs",
      startAt: "2030-01-02T03:04:05.000Z",
      properties: { appName: "Editor" },
    });
    expect(records.find((r) => r.title === "Meetings")?.startAt).toBe("2030-01-02T03:04:05.000Z");
    expect(allText()).not.toContain("TOP-SECRET");
    expect(JSON.stringify(onMemoryIndex.mock.calls)).not.toContain("TOP-SECRET");
  });

  it("reports malformed lines without echoing them and continues", async () => {
    const report = await migrateRepriseExport({
      sourcePath: jsonl("{broken PRIVATE", "", "[1]", { app_name: "Editor", ocr_text: "ok" }, { app_name: "Editor" }),
      db,
      rules,
    });
    expect(report).toMatchObject({ scanned: 4, imported: 1 });
    expect(report.errors).toHaveLength(3);
    expect(report.errors[0]).toContain("Line 1");
    expect(report.errors.join()).not.toContain("PRIVATE");
  });

  it("does not duplicate on re-import and retries failed indexing", async () => {
    const sourcePath = jsonl({ app_name: "Editor", ocr_text: "once" });
    const first = await migrateRepriseExport({
      sourcePath,
      db,
      rules,
      onMemoryIndex: async () => {
        throw new Error("index offline");
      },
    });
    expect(first).toMatchObject({ imported: 1, indexedInMemory: 0 });
    expect(first.errors[0]).toContain("index offline");

    const onMemoryIndex = vi.fn(async () => {});
    const run = () => migrateRepriseExport({ sourcePath, db, rules, onMemoryIndex });
    expect(await run()).toMatchObject({ imported: 0, indexedInMemory: 1, errors: [] });
    expect(await run()).toMatchObject({ imported: 0, indexedInMemory: 0, errors: [] });
    expect(db.listRecords()).toHaveLength(1);
  });

  it("reports a missing file", async () => {
    const report = await migrateRepriseExport({ sourcePath: join(dir, "none.jsonl"), db, rules });
    expect(report.errors).toHaveLength(1);
  });
});

describe("SQLite migration", () => {
  it("imports native Reprise moments from a plaintext SQLite export", async () => {
    // Reprise MomentStore.swift schema at ac7fc332, using synthetic rows only.
    const sourcePath = sqlite(`
      CREATE TABLE moments (
        id TEXT PRIMARY KEY, timestamp REAL NOT NULL, app_name TEXT NOT NULL,
        bundle_id TEXT NOT NULL, window_title TEXT NOT NULL, text TEXT NOT NULL,
        image_path TEXT NOT NULL, thumbnail_path TEXT NOT NULL, video_path TEXT,
        video_offset REAL, bookmarked INTEGER NOT NULL, kind TEXT NOT NULL,
        byte_count INTEGER NOT NULL CHECK(byte_count >= 0), url TEXT, text_revision INTEGER
      );
      INSERT INTO moments (id, timestamp, app_name, bundle_id, window_title, text, image_path, thumbnail_path, bookmarked, kind, byte_count)
      VALUES ('screen-1', 1893553445.125, 'Editor', 'example.editor', 'Plan', 'Ship docs', '', '', 1, 'screen', 0),
             ('meeting-1', 1893553446.5, 'Reprise', 'example.reprise', 'Standup', 'Discussed tests', '', '', 0, 'meeting', 0),
             ('excluded-1', 1893553447, '1Password', 'example.password', 'Vault', 'Not imported', '', '', 0, 'screen', 0);
    `);
    const onMemoryIndex = vi.fn(async () => {});
    const run = () => migrateRepriseExport({ sourcePath, db, rules, onMemoryIndex });
    const report = await run();
    expect(report).toMatchObject({ scanned: 3, imported: 2, filteredByExcludeApps: 1, indexedInMemory: 2, errors: [] });
    const records = db.listRecords();
    expect(records).toHaveLength(2);
    expect(records.find(r => r.title === "Plan")).toMatchObject({
      body: "Ship docs", provenance: "ocr", startAt: "2030-01-02T03:04:05.125Z",
      properties: { sourceId: "moments:screen-1", appName: "Editor", bundleId: "example.editor" },
    });
    expect(records.find(r => r.title === "Standup")).toMatchObject({
      body: "## Transcript\n\n- Discussed tests", type: "event", provenance: "ocr", startAt: "2030-01-02T03:04:06.500Z",
    });
    expect(await run()).toMatchObject({ imported: 0, indexedInMemory: 0, errors: [] });
    expect(onMemoryIndex).toHaveBeenCalledTimes(2);
  });

  it("scrubs credential-shaped strings from captured OCR text and titles before storage and indexing", async () => {
    const onMemoryIndex = vi.fn(async () => {});
    const sourcePath = jsonl({
      id: 1, app_name: "Terminal", window_title: "Deploy Bearer syntheticBearerToken0123456789",
      ocr_text: "curl -H 'Authorization: Bearer syntheticBearerToken0123456789' https://a.test/?api_key=syntheticKey123", captured_at: "2030-01-02T03:04:05Z",
    });
    const report = await migrateRepriseExport({ sourcePath, db, rules, onMemoryIndex });
    expect(report).toMatchObject({ imported: 1, indexedInMemory: 1, errors: [] });
    const [record] = db.listRecords();
    expect(record!.title).toBe("Deploy Bearer [redacted]");
    expect(record!.body).toBe("curl -H 'Authorization: Bearer [redacted]' https://a.test/?api_key=[redacted]");
    expect(JSON.stringify([db.listRecords(), onMemoryIndex.mock.calls])).not.toMatch(/syntheticBearerToken|syntheticKey123/);
  });

  it("drops a capture address that carries a credential, on fresh import and on refresh, and keeps a clean one", async () => {
    const sourcePath = sqlite(`CREATE TABLE moments (id TEXT PRIMARY KEY, timestamp REAL, app_name TEXT, window_title TEXT, text TEXT, kind TEXT, url TEXT);
      INSERT INTO moments VALUES ('s1', 1893553445, 'Browser', 'Page', 'screen text', 'screen', 'https://a.test/view?id=1&access_token=syntheticUrlToken123');`);
    const onMemoryIndex = vi.fn(async () => {});
    const run = () => migrateRepriseExport({ sourcePath, db, rules, onMemoryIndex });
    const update = (sql: string) => {
      const source = new DatabaseSync(sourcePath);
      try { source.exec(sql); } finally { source.close(); }
    };
    expect(await run()).toMatchObject({ imported: 1, indexedInMemory: 1, errors: [] });
    const record = db.listRecords()[0]!;
    expect(record.properties.url).toBeUndefined();
    expect(record.properties.repriseSeen).toEqual({});
    expect(JSON.stringify([db.listRecords(), onMemoryIndex.mock.calls])).not.toContain("syntheticUrlToken123");
    // A refresh with another token in the address keeps nothing of it either.
    update("UPDATE moments SET text='screen text 2', url='https://a.test/view?id=1&api_key=syntheticNewKey456' WHERE id='s1'");
    expect(await run()).toMatchObject({ updated: 1, errors: [] });
    expect(JSON.stringify(db.listRecords())).not.toMatch(/syntheticUrlToken123|syntheticNewKey456/);
    // An address without a credential-shaped part is kept as the link it is.
    update("UPDATE moments SET text='screen text 3', url='https://a.test/view?id=1' WHERE id='s1'");
    expect(await run()).toMatchObject({ updated: 1, errors: [] });
    expect(db.listRecords()[0]!.properties).toMatchObject({ url: "https://a.test/view?id=1", repriseSeen: { url: "https://a.test/view?id=1" } });
  });

  it("scrubs a request for pending memory indexing of a legacy capture title", async () => {
    const sourcePath = jsonl({ id: 1, app_name: "Browser", window_title: "Plan", ocr_text: "Ship docs", captured_at: "2030-01-02T03:04:05Z" });
    const onMemoryIndex = vi.fn(async () => {});
    expect(await migrateRepriseExport({ sourcePath, db, rules, onMemoryIndex })).toMatchObject({ imported: 1, indexedInMemory: 1, errors: [] });
    const record = db.listRecords()[0]!;
    db.updateRecord(record.id, { title: "Display Bearer syntheticLegacy123456789", properties: { ...record.properties, memoryIndexed: false } });
    const retry = vi.fn(async () => {});
    expect(await migrateRepriseExport({ sourcePath, db, rules, onMemoryIndex: retry })).toMatchObject({ imported: 0, indexedInMemory: 1, errors: [] });
    expect(retry.mock.calls[0]).toEqual([expect.objectContaining({ title: "Display Bearer [redacted]", content: "Ship docs" })]);
    expect(JSON.stringify(retry.mock.calls)).not.toContain("syntheticLegacy123456789");
    expect(db.getRecord(record.id)!.properties.memoryIndexed).toBe(true);
  });

  it("counts what it took out, for each capture and for the import, and leaves meetings as they were said", async () => {
    const sourcePath = sqlite(`CREATE TABLE moments (id TEXT PRIMARY KEY, timestamp REAL, app_name TEXT, window_title TEXT, text TEXT, kind TEXT, url TEXT);
      INSERT INTO moments VALUES ('s1', 1893553445, 'Browser', 'pw: syntheticPw1', 'password: syntheticPw2 api_key=syntheticKey123', 'screen', 'https://a.test/?token=syntheticUrl1'),
        ('s2', 1893553446, 'Editor', 'Plan', 'nothing in it', 'screen', NULL), ('m1', 1893553447, 'Reprise', 'Standup', 'We say password: heron7', 'meeting', NULL);`);
    const report = await migrateRepriseExport({ sourcePath, db, rules });
    expect(report).toMatchObject({ imported: 3, secretsRemoved: 4, errors: [] });
    const [first, second, meeting] = ["s1", "s2", "m1"].map((id) => db.listRecords().find(({ properties }) => properties.sourceId === `moments:${id}`)!);
    expect(first).toMatchObject({ title: "pw: [redacted]", body: "password: [redacted] api_key=[redacted]", properties: { secretsRemoved: 4 } });
    expect(second!.properties).not.toHaveProperty("secretsRemoved");
    expect(meeting!.body).toContain("password: heron7");
    expect(await migrateRepriseExport({ sourcePath, db, rules })).not.toHaveProperty("secretsRemoved");
  });

  it("obeys the setting for each capture, and another import of a library follows it, but not over what the user has written", async () => {
    const sourcePath = sqlite(`CREATE TABLE moments (id TEXT PRIMARY KEY, timestamp REAL, app_name TEXT, window_title TEXT, text TEXT, kind TEXT, url TEXT);
      INSERT INTO moments VALUES ('s1', 1893553445, 'Notes', 'One', 'password: syntheticPw1', 'screen', 'https://a.test/?token=syntheticUrl1'), ('s2', 1893553446, 'Notes', 'Two', 'password: syntheticPw2', 'screen', NULL);`);
    let scrub = false;
    const pages: string[] = [];
    const run = (after = scrub) => migrateRepriseExport({ sourcePath, db, rules, get scrubCaptures() { return scrub; }, onMemoryIndex: async ({ content }) => { pages.push(content); scrub = after; } });
    const one = (title: string) => db.listRecords().find((record) => record.title === title)!;
    // Switched on during the import.
    expect(await run(true)).toMatchObject({ imported: 2, secretsRemoved: 1 });
    expect([one("One").body, one("Two").body]).toEqual(["password: syntheticPw1", "password: [redacted]"]);
    expect(one("One").properties.url).toContain("syntheticUrl1");
    expect(pages).toEqual(["password: syntheticPw1", "password: [redacted]"]);

    expect(await run()).toMatchObject({ imported: 0, updated: 1, secretsRemoved: 2, errors: [] });
    expect(one("One")).toMatchObject({ body: "password: [redacted]", properties: { secretsRemoved: 2 } });
    expect(allText()).not.toMatch(/syntheticPw|syntheticUrl/);

    db.updateRecord(one("Two").id, { body: "My own password: syntheticOwn1" });
    scrub = false;
    expect(await run()).toMatchObject({ updated: 1, errors: [expect.stringContaining("local edits")] });
    expect(one("One").properties).not.toHaveProperty("secretsRemoved");
    scrub = true;
    await run();
    expect(one("Two").body).toBe("My own password: syntheticOwn1");
  });

  it("makes no id from a text with a password in it, and still finds what came under the older id", async () => {
    const line = { app_name: "Notes", window_title: "Plan", ocr_text: "pin password: 4711", captured_at: "2030-01-02T03:04:05Z" };
    const older = (text: string) => `reprise-${createHash("sha256").update(JSON.stringify([undefined, "Notes", "Plan", text, undefined, "2030-01-02T03:04:05.000Z"])).digest("hex").slice(0, 32)}`;
    const run = (scrubCaptures: boolean) => migrateRepriseExport({ sourcePath: jsonl(line), db, rules, scrubCaptures });
    expect(await run(true)).toMatchObject({ imported: 1 });
    expect(db.listRecords()[0]).toMatchObject({ body: "pin password: [redacted]" });
    expect(db.listRecords()[0]!.id).not.toBe(older(line.ocr_text));
    for (const scrub of [true, false]) expect(await run(scrub)).toMatchObject({ imported: 0, errors: [] });

    db.deleteRecord(db.listRecords()[0]!.id);
    db.createRecord({ id: older(line.ocr_text), type: "capture", title: "Plan", body: "from an earlier version", provenance: "ocr" });
    expect(await run(true)).toMatchObject({ imported: 0, errors: [] });
    expect(db.listRecords()).toHaveLength(1);
  });

  it("refreshes native moments in place when their OCR or transcript changes", async () => {
    const sourcePath = sqlite(`CREATE TABLE moments (id TEXT PRIMARY KEY, timestamp REAL, app_name TEXT, window_title TEXT, text TEXT, kind TEXT);
      INSERT INTO moments VALUES ('s1', 1893553445, 'Editor', 'Screen', 'old OCR', 'screen'), ('m1', 1893553446, 'Reprise', 'Meeting', 'old transcript', 'meeting');`);
    const onMemoryIndex = vi.fn(async () => {});
    const run = () => migrateRepriseExport({ sourcePath, db, rules, onMemoryIndex });
    expect(await run()).toMatchObject({ imported: 2, indexedInMemory: 2, errors: [] });
    const ids = db.listRecords().map(r => r.id).sort();
    const source = new DatabaseSync(sourcePath);
    source.exec("UPDATE moments SET text = CASE id WHEN 's1' THEN 'new OCR' ELSE 'new transcript' END");
    source.close();
    expect(await run()).toMatchObject({ imported: 0, updated: 2, indexedInMemory: 2, errors: [] });
    expect(db.listRecords().map(r => r.id).sort()).toEqual(ids);
    expect(db.listRecords().map(r => r.body).sort()).toEqual(["## Transcript\n\n- new transcript", "new OCR"]);
    expect(await run()).toMatchObject({ imported: 0, indexedInMemory: 0, errors: [] });
    expect(onMemoryIndex).toHaveBeenCalledTimes(4);
  });

  it("preserves a locally edited native capture and retries a failed refresh without duplicates", async () => {
    const sourcePath = sqlite(`CREATE TABLE moments (id TEXT PRIMARY KEY, app_name TEXT, window_title TEXT, text TEXT, kind TEXT);
      INSERT INTO moments VALUES ('s1', 'Editor', 'Screen', 'old OCR', 'screen');`);
    const update = (text: string) => {
      const source = new DatabaseSync(sourcePath);
      try { source.prepare("UPDATE moments SET text=?").run(text); } finally { source.close(); }
    };
    const onMemoryIndex = vi.fn(async () => ({ pageHash: "a".repeat(64) }));
    const run = () => migrateRepriseExport({ sourcePath, db, rules, onMemoryIndex });
    expect(await run()).toMatchObject({ imported: 1, indexedInMemory: 1, errors: [] });
    const record = db.listRecords()[0]!;
    db.updateRecord(record.id, { tags: ["my tag"], status: "done" });
    update("new OCR");
    onMemoryIndex.mockRejectedValueOnce(new Error("offline"));
    expect(await run()).toMatchObject({ imported: 0, updated: 1, indexedInMemory: 0, errors: [expect.stringContaining("offline")] });
    expect(await run()).toMatchObject({ imported: 0, indexedInMemory: 1, errors: [] });
    expect(onMemoryIndex.mock.lastCall).toEqual([expect.objectContaining({
      nativeMoment: { recordId: record.id, previousPageHash: "a".repeat(64) },
    })]);
    expect(db.getRecord(record.id)).toMatchObject({ body: "new OCR", tags: ["my tag"], status: "done" });
    db.updateRecord(record.id, { body: "Local edit" });
    update("Third OCR");
    expect(await run()).toMatchObject({ imported: 0, indexedInMemory: 0, errors: [expect.stringContaining("local edits")] });
    expect(db.getRecord(record.id)?.body).toBe("Local edit");
  });

  it("inherits the app from linked rows before filtering", async () => {
    const sourcePath = sqlite(`
      CREATE TABLE captures (id INTEGER PRIMARY KEY, app_name TEXT, window_title TEXT, ocr_text TEXT, captured_at TEXT);
      CREATE TABLE frames (id INTEGER PRIMARY KEY, capture_id INTEGER, text TEXT);
      CREATE TABLE transcripts (id INTEGER PRIMARY KEY, frame_id INTEGER, text TEXT);
      INSERT INTO captures VALUES (1, 'Editor', 'Plan', 'visible', '2030-01-02 03:04:05'), (2, 'Bitwarden', 'Vault', 'SECRET-A', NULL);
      INSERT INTO frames VALUES (1, 1, 'frame text'), (2, 2, 'SECRET-B');
      INSERT INTO transcripts VALUES (1, 1, 'spoken'), (2, 2, 'SECRET-C'), (3, 99, 'SECRET-D');
    `);
    const report = await migrateRepriseExport({ sourcePath, db, rules });
    expect(report).toMatchObject({ scanned: 7, imported: 3, filteredByExcludeApps: 3 });
    expect(report.errors).toEqual([expect.stringContaining("transcripts row 3")]);
    expect(db.listRecords().map((r) => r.body).sort()).toEqual(["frame text", "spoken", "visible"]);
    expect(db.listRecords().every((r) => r.provenance === "ocr" && r.startAt === "2030-01-02T03:04:05.000Z")).toBe(true);
    expect(allText()).not.toContain("SECRET");
  });

  it("warns when a table carries no app information", async () => {
    const sourcePath = sqlite("CREATE TABLE transcripts (text TEXT); INSERT INTO transcripts VALUES ('hello');");
    const report = await migrateRepriseExport({ sourcePath, db, rules });
    expect(report.imported).toBe(1);
    expect(report.errors).toEqual([expect.stringContaining("no app information")]);
  });

  it("reports databases without known tables", async () => {
    const report = await migrateRepriseExport({ sourcePath: sqlite("CREATE TABLE other (id)"), db, rules });
    expect(report.errors).toEqual([expect.stringContaining("No captures")]);
  });

  it("rejects encrypted databases", async () => {
    const sourcePath = join(dir, "vault.db");
    writeFileSync(sourcePath, randomBytes(8192));
    const report = await migrateRepriseExport({ sourcePath, db, rules });
    expect(report).toMatchObject({ scanned: 0, imported: 0 });
    expect(report.errors).toEqual([expect.stringContaining("encrypted")]);
  });
});

describe("RepriseCaptureController", () => {
  it("toggles the preference without claiming to record", () => {
    const controller = new RepriseCaptureController({ getRules: () => rules, platform: "darwin" });
    expect(controller.status()).toMatchObject({ enabled: false, capturing: false, platformSupported: true });
    expect(controller.enable()).toMatchObject({ enabled: true, capturing: false, nativeBackendAvailable: false });
    expect(controller.disable().enabled).toBe(false);
    expect(() => controller.updateConfig({ intervalSeconds: 0 })).toThrow(RangeError);
  });

  it("captures nothing while disabled and follows current exclusion rules", () => {
    let current = rules;
    const controller = new RepriseCaptureController({ getRules: () => current, platform: "plan9" });
    expect(controller.status().platformSupported).toBe(false);
    const editor = { appName: "Editor", secureFieldActive: false };
    expect(controller.shouldCapture(editor)).toEqual({ allowed: false, matchedRule: "capture:disabled" });
    controller.enable();
    expect(controller.shouldCapture(editor)).toEqual({ allowed: true });
    expect(controller.shouldCapture({ ...editor, appName: "1Password" })).toEqual({ allowed: false, matchedRule: "excludeApps:1Password" });
    current = { ...rules, excludeApps: ["Editor"] };
    expect(controller.shouldCapture(editor)).toEqual({ allowed: false, matchedRule: "excludeApps:Editor" });
  });

  it("asks for an explicit no about password fields before a capture, unless the user switched that off", () => {
    let skip = true;
    const controller = new RepriseCaptureController({ getRules: () => rules, skipSecureFields: () => skip, config: { enabled: true } });
    const unknown = [{}, { secureFieldActive: undefined }, { secureFieldActive: null }, { secureFieldActive: "false" }, { secureFieldActive: 0 },
      { secureFieldActive: true }, { secureField: false }].map((state) => ({ appName: "Editor", ...state }) as unknown as CapturePreflight);
    for (const candidate of unknown) expect(controller.shouldCapture(candidate)).toEqual({ allowed: false, matchedRule: "secureField" });
    expect(controller.shouldCapture({ appName: "Editor", secureFieldActive: false })).toEqual({ allowed: true });
    // Without a setting to read it is on.
    expect(new RepriseCaptureController({ getRules: () => rules, config: { enabled: true } }).shouldCapture(unknown[0]!).allowed).toBe(false);
    skip = false;
    for (const candidate of unknown) {
      expect(controller.shouldCapture(candidate)).toEqual({ allowed: true });
      expect(controller.shouldCapture({ ...candidate, appName: "1Password" }).allowed).toBe(false);
    }
  });
});
