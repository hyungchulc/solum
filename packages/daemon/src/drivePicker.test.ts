import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { pickedDriveFilesOf } from "./drivePicker.js";

const FILE_ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz012345";
const ROUTE = "/api/connectors/google/drive/picked";

let workspaceDir: string;
let ctx: SolumContext;
let server: http.Server;

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-drive-picker-"));
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  await ctx.inboxServer.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  await rm(workspaceDir, { recursive: true, force: true });
});

/** `asked` sends the `X-Solum-Request: 1` header of the user's app; without it the request is one of a bare client. */
async function call(method: string, route: string, body?: unknown, asked = false) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, {
    method,
    headers: { "Content-Type": "application/json", ...(asked && { "X-Solum-Request": "1" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : undefined };
}

async function ok(method: string, route: string, body?: unknown, asked = false) {
  const { status, data } = await call(method, route, body, asked);
  expect(status, JSON.stringify(data)).toBe(200);
  return data;
}

const settingsAudit = () => ctx.db.listAudit({ limit: 500 }).filter(({ action }) => action === "settings_change");

describe("Google Drive Picker picked files API (#521, slice 3h)", () => {
  it("lists nothing at first, records a pick only with the header, and lists newest pick first with the count and cap", async () => {
    // A plain GET reads with no header: empty, with the cap named.
    expect(await ok("GET", ROUTE)).toEqual({ files: [], count: 0, max: 200 });
    expect(settingsAudit()).toEqual([]);

    // Without the header a POST is refused with 403 before anything is validated or audited.
    const refused = await call("POST", ROUTE, { fileId: FILE_ID, name: "Must not be recorded" });
    expect(refused.status).toBe(403);
    expect(refused.data.error).toContain("X-Solum-Request: 1");
    expect(await ok("GET", ROUTE)).toEqual({ files: [], count: 0, max: 200 });
    expect(settingsAudit()).toEqual([]);

    // With the header the pick is kept: id, normalized name, lower-cased MIME type, pick time.
    const first = await ok("POST", ROUTE, { fileId: FILE_ID, name: "  보고서\n초안.pdf ", mimeType: "Application/PDF" }, true);
    expect(first.created).toBe(true);
    expect(first.file).toMatchObject({ fileId: FILE_ID, name: "보고서 초안.pdf", mimeType: "application/pdf" });
    expect(Number.isFinite(Date.parse(first.file.pickedAt))).toBe(true);
    expect(first.count).toBe(1);
    expect(first.max).toBe(200);
    expect(first.files).toEqual([first.file]);
    expect(settingsAudit()[0]).toMatchObject({
      action: "settings_change", provenance: "user_direct", actor: "desktop_ui", allowed: true,
      target: "record a file picked in the Google Drive picker for Google Workspace",
    });

    // Picking the same file again is idempotent: one row, created false.
    const again = await ok("POST", ROUTE, { fileId: FILE_ID, name: "보고서 초안.pdf" }, true);
    expect(again.created).toBe(false);
    expect(again.count).toBe(1);
    expect(again.files).toHaveLength(1);

    // A second file is listed before the first, and the list is bounded by `limit` (50 by default, 1 to 200).
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await ok("POST", ROUTE, { fileId: "second_file-2", name: "Second", mimeType: "text/plain" }, true);
    expect(second.count).toBe(2);
    expect(second.files.map((file: { fileId: string }) => file.fileId)).toEqual(["second_file-2", FILE_ID]);
    const listed = await ok("GET", ROUTE);
    expect(listed).toEqual({ files: second.files, count: 2, max: 200 });
    expect((await ok("GET", `${ROUTE}?limit=1`)).files.map((file: { fileId: string }) => file.fileId)).toEqual(["second_file-2"]);
    for (const limit of ["0", "201", "abc", "-1", "1.5"]) {
      expect((await call("GET", `${ROUTE}?limit=${limit}`)).status, limit).toBe(400);
    }
  });

  it("refuses bad input with 400 before anything is audited, and stores no body, token or account address", async () => {
    const before = settingsAudit().length;
    const invalid: unknown[] = [
      {}, [], "text", { fileId: "" }, { fileId: "   " }, { fileId: 123 }, { fileId: "bad/id" }, { fileId: "bad.id" },
      { fileId: "x".repeat(257) }, { fileId: "has space" }, { fileId: "ok_1", name: 42 }, { fileId: "ok_1", mimeType: "no-slash" },
      { fileId: "ok_1", mimeType: "application/" }, { fileId: "ok_1", name: null, mimeType: 7 },
    ];
    for (const body of invalid) {
      const { status } = await call("POST", ROUTE, body, true);
      expect(status, JSON.stringify(body)).toBe(400);
    }
    expect(await ok("GET", ROUTE)).toEqual({ files: [], count: 0, max: 200 });
    expect(settingsAudit().length).toBe(before);

    // The picker's own answer can carry more than Solum keeps: only id, name and MIME type are read.
    const secretBody = "THE FILE BODY THAT MUST NEVER BE STORED";
    const token = "ya29.fake-access-token-never-stored";
    const account = "owner@example.com";
    const picked = await ok("POST", ROUTE, {
      fileId: FILE_ID, name: "Plan", mimeType: "text/plain", body: secretBody, content: secretBody, token, account, email: account,
    }, true);
    expect(picked.file).not.toHaveProperty("body");
    expect(picked.file).not.toHaveProperty("token");
    const answers = JSON.stringify(picked) + JSON.stringify(await ok("GET", ROUTE));
    expect(answers).not.toContain(secretBody);
    expect(answers).not.toContain(token);
    expect(answers).not.toContain(account);

    // The row has the device-local account ID and the four file fields only; the audit log has fixed words only:
    // no file name, id, body, token or account.
    const rows = ctx.db.sqlite.prepare("SELECT * FROM drive_picked_files").all() as Record<string, unknown>[];
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0] as object).sort()).toEqual(["account_id", "file_id", "mime_type", "name", "picked_at"]);
    expect(rows[0]?.account_id).toBe("legacy");
    expect(JSON.stringify(rows)).not.toContain(secretBody);
    expect(JSON.stringify(rows)).not.toContain(token);
    expect(JSON.stringify(rows)).not.toContain(account);
    const audit = JSON.stringify(ctx.db.listAudit({ limit: 500 }));
    expect(audit).not.toContain(secretBody);
    expect(audit).not.toContain(token);
    expect(audit).not.toContain(account);
    expect(audit).not.toContain("Plan");
    expect(audit).not.toContain(FILE_ID);
  });

  it("removes one picked file and clears all of them, each needing the header, with 400 on a bad id and no audit on a no-op", async () => {
    await ok("POST", ROUTE, { fileId: "file_1", name: "One" }, true);
    await ok("POST", ROUTE, { fileId: "file_2", name: "Two" }, true);
    const auditsAfterPicks = settingsAudit().length;

    // Without the header, neither delete does anything.
    expect((await call("DELETE", `${ROUTE}/file_1`)).status).toBe(403);
    expect((await call("DELETE", ROUTE)).status).toBe(403);
    expect((await ok("GET", ROUTE)).count).toBe(2);
    expect(settingsAudit().length).toBe(auditsAfterPicks);

    // A bad file id in the path is 400 and changes nothing.
    expect((await call("DELETE", `${ROUTE}/bad.id`, undefined, true)).status).toBe(400);
    expect((await call("DELETE", `${ROUTE}/bad.id`, undefined, true)).data.error).toContain("Google Drive file id");
    expect((await ok("GET", ROUTE)).count).toBe(2);

    // One file goes, and the audit names fixed words only — no file name or id.
    const removed = await ok("DELETE", `${ROUTE}/file_1`, undefined, true);
    expect(removed.removed).toBe(true);
    expect(removed.count).toBe(1);
    expect(removed.files.map((file: { fileId: string }) => file.fileId)).toEqual(["file_2"]);
    expect(settingsAudit()[0]).toMatchObject({
      provenance: "user_direct", actor: "desktop_ui", allowed: true,
      target: "forget a file picked in the Google Drive picker for Google Workspace",
    });
    // Removing it again is not an error, and changes nothing so nothing is audited.
    const auditsAfterRemove = settingsAudit().length;
    const missing = await ok("DELETE", `${ROUTE}/file_1`, undefined, true);
    expect(missing.removed).toBe(false);
    expect(missing.count).toBe(1);
    expect(settingsAudit().length).toBe(auditsAfterRemove);
    // The same route with an unknown but valid id is the same no-op.
    expect((await ok("DELETE", `${ROUTE}/never_picked`, undefined, true)).removed).toBe(false);

    // Clearing all removes the rest and says how many there were; a second clear is a no-op.
    const cleared = await ok("DELETE", ROUTE, undefined, true);
    expect(cleared.cleared).toBe(1);
    expect(cleared.count).toBe(0);
    expect(cleared.files).toEqual([]);
    expect(settingsAudit()[0]).toMatchObject({
      provenance: "user_direct", actor: "desktop_ui", allowed: true,
      target: "forget every file picked in the Google Drive picker for Google Workspace",
    });
    const auditsAfterClear = settingsAudit().length;
    expect((await ok("DELETE", ROUTE, undefined, true)).cleared).toBe(0);
    expect(settingsAudit().length).toBe(auditsAfterClear);
    expect(JSON.stringify(settingsAudit())).not.toContain(FILE_ID);
  });

  it("caps the picked files at 200 and answers 409 for a new file beyond the cap without auditing or dropping one", async () => {
    const store = pickedDriveFilesOf(ctx.db);
    for (let i = 0; i < 199; i++) store.pick({ fileId: `file_${i}` });
    expect(store.count()).toBe(199);
    expect((await ok("POST", ROUTE, { fileId: "file_199" }, true)).count).toBe(200);
    const auditsAtCap = settingsAudit().length;

    const full = await call("POST", ROUTE, { fileId: "one_too_many" }, true);
    expect(full.status).toBe(409);
    expect(full.data.error).toContain("at most 200 picked Google Drive files");
    expect(store.count()).toBe(200);
    expect(store.get("one_too_many")).toBeUndefined();
    expect(store.get("file_0")).toBeDefined();
    // The refused pick left no audit entry; a pick of a file already kept still works at the cap.
    expect(settingsAudit().length).toBe(auditsAtCap);
    expect((await ok("POST", ROUTE, { fileId: "file_0", name: "Again" }, true)).created).toBe(false);
    // Removing one makes room for a new one.
    await ok("DELETE", `${ROUTE}/file_0`, undefined, true);
    expect((await ok("POST", ROUTE, { fileId: "one_too_many" }, true)).created).toBe(true);
    expect(store.count()).toBe(200);
  });

  it("clears the picked files when the Google account is disconnected", async () => {
    await ok("POST", ROUTE, { fileId: "file_1", name: "One" }, true);
    await ok("POST", ROUTE, { fileId: "file_2", name: "Two" }, true);
    expect((await ok("GET", ROUTE)).count).toBe(2);
    // Nothing is connected, so Google is not called; the disconnect still ends whatever was picked.
    const disconnected = await ok("POST", "/api/connectors/google/disconnect");
    expect(disconnected.revoked).toBe(false);
    expect(await ok("GET", ROUTE)).toEqual({ files: [], count: 0, max: 200 });
    // The registry still works after the connection is gone.
    expect((await ok("POST", ROUTE, { fileId: "file_3" }, true)).created).toBe(true);
  });
});
