import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { openGoogleConnection } from "./google.js";
import {
  cleanPickedDriveFileId, cleanPickedDriveFileMime, cleanPickedDriveFileName, clearRestoredPickedDriveFiles, PICKED_DRIVE_FILE_LIMITS,
  PickedDriveFiles, PickedDriveFilesError, pickedDriveFileInputOf, type PickDriveFileInput,
} from "./pickedDriveFiles.js";

const FILE_ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz012345";
const GOOGLE_DOC = "application/vnd.google-apps.document";

let dir: string, db: OneDb, store: PickedDriveFiles;
let clock = Date.UTC(2026, 11, 30, 7, 0, 0);
const now = () => clock;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-picked-drive-"));
  db = new OneDb({ workspaceDir: dir });
  store = new PickedDriveFiles(db, now);
});

afterEach(() => {
  try { db.close(); } catch { /* Closed by the test. */ }
  rmSync(dir, { recursive: true, force: true });
});

describe("the Google Drive Picker picked-file registry (#521, slice 3h)", () => {
  it("validates a file id strictly and bounds, normalizes and validates a name and a MIME type", () => {
    // A file id is `[A-Za-z0-9_-]{1,256}`; whitespace around it is trimmed, anything else is refused.
    expect(cleanPickedDriveFileId(FILE_ID)).toBe(FILE_ID);
    expect(cleanPickedDriveFileId(` ${FILE_ID} `)).toBe(FILE_ID);
    expect(cleanPickedDriveFileId("a_b-C9")).toBe("a_b-C9");
    expect(cleanPickedDriveFileId("x".repeat(256))).toHaveLength(256);
    for (const bad of ["", "   ", "a/b", "a.b", "has space", "한글", "x".repeat(257), "a?b", "a=b", "a#b", 42, null, undefined, {}]) {
      expect(() => cleanPickedDriveFileId(bad), JSON.stringify(bad)).toThrow(/Google Drive file id/);
    }

    // A name becomes one line: NFC, control and format characters turned into spaces, blanks collapsed, at most 300.
    expect(cleanPickedDriveFileName("  보고서\t초안\n.pdf  ")).toBe("보고서 초안 .pdf");
    expect(cleanPickedDriveFileName("e\u0301")).toBe("\u00e9");
    expect(cleanPickedDriveFileName("a\u0000b\u001fc\u007fd\u202ee")).toBe("a b c d e");
    expect(cleanPickedDriveFileName("x".repeat(400))).toHaveLength(PICKED_DRIVE_FILE_LIMITS.name);
    expect(cleanPickedDriveFileName("   ")).toBeUndefined();
    expect(cleanPickedDriveFileName("\n\t")).toBeUndefined();
    expect(cleanPickedDriveFileName(undefined)).toBeUndefined();
    expect(cleanPickedDriveFileName(null)).toBeUndefined();
    expect(() => cleanPickedDriveFileName(42)).toThrow(/file name/);

    // A MIME type is lower-cased, parameters dropped, a `type/subtype` of at most 200 characters.
    expect(cleanPickedDriveFileMime("Application/PDF")).toBe("application/pdf");
    expect(cleanPickedDriveFileMime(" text/plain; charset=utf-8 ")).toBe("text/plain");
    expect(cleanPickedDriveFileMime(GOOGLE_DOC)).toBe(GOOGLE_DOC);
    expect(cleanPickedDriveFileMime("  ")).toBeUndefined();
    expect(cleanPickedDriveFileMime(undefined)).toBeUndefined();
    for (const bad of ["no-slash", "a/b/c", "application/", "/pdf", "x".repeat(300), "a b/c", 42, {}]) {
      expect(() => cleanPickedDriveFileMime(bad), JSON.stringify(bad)).toThrow(/MIME type/);
    }

    // Only fileId, name and mimeType are read; a body, a token or an account address on the input is ignored.
    const input = pickedDriveFileInputOf({ fileId: FILE_ID, name: " Plan \n.docx ", mimeType: "Application/DOCX", body: "secret body", token: "ya29.secret", account: "owner@example.com" });
    expect(input).toEqual({ fileId: FILE_ID, name: "Plan .docx", mimeType: "application/docx" });
    expect(Object.keys(input).sort()).toEqual(["fileId", "mimeType", "name"]);
    expect(pickedDriveFileInputOf({ fileId: FILE_ID })).toEqual({ fileId: FILE_ID });
    for (const bad of [null, undefined, [], "file", 7]) expect(() => pickedDriveFileInputOf(bad)).toThrow(/must be an object/);
    expect(() => pickedDriveFileInputOf({ name: "no id" })).toThrow(/file id/);
  });

  it("stores only the id, the name, the MIME type and the pick time — never a body, a token or an account address", () => {
    const secretBody = "This is the file body, which must never be stored.";
    const token = "ya29.fake-access-token-never-stored";
    const account = "owner@example.com";
    const { file, created } = store.pick({
      fileId: FILE_ID, name: "  보고서\n\t최종.pdf ", mimeType: "Application/PDF",
      body: secretBody, content: secretBody, token, account, email: account,
    } as unknown as PickDriveFileInput);
    expect(created).toBe(true);
    expect(file).toEqual({ fileId: FILE_ID, name: "보고서 최종.pdf", mimeType: "application/pdf", pickedAt: new Date(clock).toISOString() });
    expect(store.get(FILE_ID)).toEqual(file);
    expect(store.count()).toBe(1);

    // The table holds only the device-local account ID and the four allowed file fields.
    const columns = (db.sqlite.prepare("SELECT name FROM pragma_table_info(?)").all("drive_picked_files") as { name: string }[]).map(({ name }) => name).sort();
    expect(columns).toEqual(["account_id", "file_id", "mime_type", "name", "picked_at"]);
    const rows = db.sqlite.prepare("SELECT * FROM drive_picked_files").all();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(secretBody);
    expect(JSON.stringify(rows)).not.toContain(token);
    expect(JSON.stringify(rows)).not.toContain(account);
    // Nor in the database file on disk.
    const bytes = [db.dbPath, `${db.dbPath}-wal`].filter((path) => existsSync(path)).map((path) => readFileSync(path).toString("latin1")).join("");
    expect(bytes.includes(secretBody)).toBe(false);
    expect(bytes.includes(token)).toBe(false);
    expect(bytes.includes(account)).toBe(false);

    // A pick without a name or a MIME type is kept with just the id and the time.
    const bare = store.pick({ fileId: "bare_file-1" });
    expect(bare.created).toBe(true);
    expect(bare.file).toEqual({ fileId: "bare_file-1", pickedAt: new Date(clock).toISOString() });
    expect(store.get("bare_file-1")).toEqual(bare.file);
  });

  it("keeps one row per file and picking the same file again is idempotent", () => {
    const first = store.pick({ fileId: FILE_ID, name: "Draft", mimeType: "text/plain" });
    expect(first.created).toBe(true);
    expect(first.file.pickedAt).toBe(new Date(clock).toISOString());

    // Picked again later with a new name and type: still one row, refreshed, and pickedAt moves.
    clock += 60_000;
    const second = store.pick({ fileId: FILE_ID, name: "Final", mimeType: "Application/PDF" });
    expect(second.created).toBe(false);
    expect(second.file).toEqual({ fileId: FILE_ID, name: "Final", mimeType: "application/pdf", pickedAt: new Date(clock).toISOString() });
    expect(store.count()).toBe(1);

    // A third pick without a name or type keeps the ones already known.
    clock += 60_000;
    const third = store.pick({ fileId: FILE_ID });
    expect(third.created).toBe(false);
    expect(third.file).toEqual({ fileId: FILE_ID, name: "Final", mimeType: "application/pdf", pickedAt: new Date(clock).toISOString() });
    expect(store.list()).toEqual([third.file]);

    // A bad pick leaves the stored row alone.
    expect(() => store.pick({ fileId: "bad/id", name: "Nope" })).toThrow(/file id/);
    expect(() => store.pick({ fileId: FILE_ID, name: "Nope", mimeType: "not a mime" })).toThrow(/MIME type/);
    expect(store.get(FILE_ID)).toEqual(third.file);
  });

  it("lists newest pick first, bounds the list, removes one file and clears all of them", () => {
    for (let i = 1; i <= 5; i++) {
      clock += 1000;
      store.pick({ fileId: `file_${i}`, name: `File ${i}`, mimeType: "text/plain" });
    }
    expect(store.list().map(({ fileId }) => fileId)).toEqual(["file_5", "file_4", "file_3", "file_2", "file_1"]);
    expect(store.list({ limit: 2 }).map(({ fileId }) => fileId)).toEqual(["file_5", "file_4"]);
    for (const limit of [0, -1, 1.5, PICKED_DRIVE_FILE_LIMITS.listMax + 1, NaN]) {
      expect(() => store.list({ limit }), String(limit)).toThrow(/limit must be/);
    }
    // Re-picking an old file moves it to the front.
    clock += 1000;
    expect(store.pick({ fileId: "file_1" }).created).toBe(false);
    expect(store.list().map(({ fileId }) => fileId)[0]).toBe("file_1");

    // Removing one file removes only that one; removing it again is not an error.
    expect(store.remove("file_3")).toBe(true);
    expect(store.remove("file_3")).toBe(false);
    expect(store.get("file_3")).toBeUndefined();
    expect(store.count()).toBe(4);
    expect(store.list().map(({ fileId }) => fileId)).not.toContain("file_3");
    expect(() => store.remove("bad/id")).toThrow(/file id/);

    // Clearing removes every row and says how many there were; a second clear finds none.
    expect(store.clear()).toBe(4);
    expect(store.count()).toBe(0);
    expect(store.list()).toEqual([]);
    expect(store.clear()).toBe(0);
    // It is kept in One DB for another instance.
    store.pick({ fileId: FILE_ID, name: "Kept" });
    expect(new PickedDriveFiles(db).get(FILE_ID)).toMatchObject({ fileId: FILE_ID, name: "Kept" });
  });

  it("caps the files one workspace keeps and refuses a new pick beyond the cap without dropping anything", () => {
    expect(PICKED_DRIVE_FILE_LIMITS.maxFiles).toBe(200);
    for (let i = 0; i < PICKED_DRIVE_FILE_LIMITS.maxFiles; i++) {
      expect(store.pick({ fileId: `file_${i}` }).created).toBe(true);
    }
    expect(store.count()).toBe(PICKED_DRIVE_FILE_LIMITS.maxFiles);
    // The next new file is refused, and nothing already kept is dropped to make room.
    let caught: unknown;
    try { store.pick({ fileId: "one_too_many" }); } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(PickedDriveFilesError);
    expect((caught as PickedDriveFilesError).code).toBe("limit_reached");
    expect((caught as Error).message).toMatch(/at most 200 picked Google Drive files/);
    expect(store.get("one_too_many")).toBeUndefined();
    expect(store.count()).toBe(PICKED_DRIVE_FILE_LIMITS.maxFiles);
    expect(store.get("file_0")).toBeDefined();
    // Picking a file that is already kept still works at the cap.
    expect(store.pick({ fileId: "file_0", name: "Again" }).created).toBe(false);
    // Once one is removed, a new one fits again.
    expect(store.remove("file_0")).toBe(true);
    expect(store.pick({ fileId: "one_too_many" }).created).toBe(true);
    expect(store.count()).toBe(PICKED_DRIVE_FILE_LIMITS.maxFiles);
  });

  it("clears every picked file on a restore, and does not fail on a database that never had the table", () => {
    store.pick({ fileId: "file_1", name: "One" });
    store.pick({ fileId: "file_2", name: "Two" });
    clearRestoredPickedDriveFiles(db.sqlite);
    expect(store.count()).toBe(0);
    expect(store.list()).toEqual([]);
    expect(() => clearRestoredPickedDriveFiles(db.sqlite)).not.toThrow();
    // A database with no such table is left as it is.
    db.sqlite.exec("DROP TABLE drive_picked_files");
    expect(() => clearRestoredPickedDriveFiles(db.sqlite)).not.toThrow();
  });

  it("clears every picked file when the Google account is disconnected, and keeps them across a re-pick after reconnect", async () => {
    const google = openGoogleConnection(db);
    try {
      store.pick({ fileId: "file_1", name: "One", mimeType: "application/pdf" });
      store.pick({ fileId: "file_2", name: "Two" });
      expect(store.count()).toBe(2);
      const { revoked } = await google.disconnect();
      expect(revoked).toBe(false);
      expect(store.count()).toBe(0);
      expect(store.list()).toEqual([]);
      expect(store.get("file_1")).toBeUndefined();
      // The store still works after the connection is gone: a later pick is kept again.
      expect(store.pick({ fileId: "file_1" }).created).toBe(true);
      expect(store.count()).toBe(1);
    } finally {
      await google.close();
    }
  });

  it("answers whether a file id is picked and lists every picked id, failing closed for a value that is not an id", () => {
    expect(store.has(FILE_ID)).toBe(false);
    expect(store.ids()).toEqual([]);
    clock += 1000;
    store.pick({ fileId: "first_file" }, { at: clock });
    clock += 1000;
    store.pick({ fileId: FILE_ID }, { at: clock });
    expect(store.has("first_file")).toBe(true);
    expect(store.has(FILE_ID)).toBe(true);
    expect(store.has(` ${FILE_ID} `)).toBe(true);
    expect(store.has("never_picked")).toBe(false);
    // Anything that is not a Google file id is simply not picked, never an error on the read path.
    for (const bad of ["", "a/b", "has space", "x".repeat(257), 42 as unknown as string, undefined as unknown as string]) {
      expect(store.has(bad), JSON.stringify(bad)).toBe(false);
    }
    // Newest pick first, and a removed pick is gone at once.
    expect(store.ids()).toEqual([FILE_ID, "first_file"]);
    expect(store.remove("first_file")).toBe(true);
    expect(store.has("first_file")).toBe(false);
    expect(store.ids()).toEqual([FILE_ID]);
  });
});
