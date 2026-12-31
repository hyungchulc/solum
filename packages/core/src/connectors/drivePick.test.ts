import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { Credentials } from "../security/credentials.js";
import { connectorCredentialName, newConnectorAccountId } from "./connectorStore.js";
import { DrivePick } from "./drivePick.js";
import { CONNECTOR_CREDENTIALS_FOLDER, GoogleConnection } from "./google.js";
import { CLIENT_ID, CLIENT_SECRET, FakeGoogle, visitCallback } from "./google.testServer.js";
import { PICKED_DRIVE_FILE_LIMITS, PickedDriveFiles } from "./pickedDriveFiles.js";

const DRIVE_FILE = "https://www.googleapis.com/auth/drive.file";
let dir: string, db: OneDb, fake: FakeGoogle, google: GoogleConnection, files: PickedDriveFiles;

/** What each account may read at the stand-in, by subject. */
let readable: Record<string, Record<string, { name: string; mimeType: string; trashed?: boolean }>>;

async function connect(service: string, subject: string) {
  await google.saveClient({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
  const address = new URL((await google.beginSignIn({ serviceId: service })).address!);
  fake.subject = subject; fake.email = `owner-${subject}@example.test`;
  await visitCallback(address.searchParams.get("redirect_uri")!, { state: address.searchParams.get("state")!, code: fake.grant(address.searchParams) });
  await google.settled();
}
/** The browser comes back from the picker with these ids, or with what else is given. */
async function back(address: string, ids: string[], over: Record<string, string> = {}) {
  const url = new URL(address);
  const page = await visitCallback(url.searchParams.get("redirect_uri")!, { state: url.searchParams.get("state")!, code: fake.grant(url.searchParams), scope: DRIVE_FILE, picked_file_ids: ids.join(","), ...over });
  await google.settled();
  return page;
}
const kept = () => files.list({ limit: 200 }).map(({ fileId, name }) => [fileId, name]).sort();

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-drive-pick-")); db = new OneDb({ workspaceDir: dir });
  fake = new FakeGoogle(); fake.bindIdentityPerToken = true; await fake.listen();
  const accountId = newConnectorAccountId();
  google = new GoogleConnection(db, new Credentials(dir, CONNECTOR_CREDENTIALS_FOLDER), { endpoints: fake.endpoints, accountId });
  files = new PickedDriveFiles(db, Date.now, accountId);
  readable = { "1000": { "file-plan": { name: "Plan", mimeType: "application/vnd.google-apps.document" }, "file-list": { name: "List.csv", mimeType: "text/csv" }, "file-old": { name: "Old", mimeType: "text/plain", trashed: true } }, "2000": { "file-other": { name: "Of somebody else", mimeType: "text/plain" } } };
  fake.on(/^\/drive\/v3\/files\//, (req) => {
    const subject = fake.accessTokens.get(req.auth?.replace(/^Bearer /, "") ?? "")?.subject ?? "", id = decodeURIComponent(req.url.pathname.split("/").at(-1)!), file = readable[subject]?.[id];
    return file ? { body: { id, ...file } } : { status: 404, body: { error: { code: 404, message: "File not found" } } };
  });
});
afterEach(async () => { await google.close(); await fake.close(); db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

describe("picking files in Google Drive (against a stand-in, not the real picker)", () => {
  it("asks Google for its picker with drive.file alone, and keeps only what the connected account can read", async () => {
    await connect("drive", "1000");
    const pick = new DrivePick(google, files), { address } = await pick.begin(), asked = new URL(address).searchParams;
    expect(pick.state()).toMatchObject({ state: "waiting" });
    expect(asked.get("scope")).toBe(DRIVE_FILE);
    expect([asked.get("trigger_onepick"), asked.get("allow_multiple"), asked.get("prompt"), asked.get("access_type"), asked.get("response_type")]).toEqual(["true", "true", "consent", "online", "code"]);
    expect(asked.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    const before = google.accountEvidence(), page = await back(address, ["file-plan", "file-list", "file-old", "file-other", "file-plan", "not an id"]);
    expect(page.text).toContain("Your files are in Solum");
    expect(pick.state()).toEqual({ state: "done", added: 2, unread: 2, over: 0 });
    expect(kept()).toEqual([["file-list", "List.csv"], ["file-plan", "Plan"]]);
    // The connection is the one that it was: no other token, no other permission, nothing revoked.
    expect(google.accountEvidence()).toEqual(before);
    expect(fake.revoked).toEqual([]);
    // Where it stands says counts and no more.
    expect(JSON.stringify(pick.state())).not.toMatch(/file-|Plan|example/);
  });

  it("keeps nothing of a pick made in another Google account", async () => {
    await connect("drive", "1000");
    const pick = new DrivePick(google, files), { address } = await pick.begin();
    fake.subject = "2000";
    expect((await back(address, ["file-other"])).text).toContain("No file was added");
    expect(pick.state()).toEqual({ state: "failed", why: "none", added: 0, unread: 1, over: 0 });
    expect(files.count()).toBe(0);
  });

  it("says when it was closed at Google, when no file came, and when it took too long", async () => {
    await connect("drive", "1000");
    const pick = new DrivePick(google, files);
    let url = new URL((await pick.begin()).address);
    await visitCallback(url.searchParams.get("redirect_uri")!, { state: url.searchParams.get("state")!, error: "access_denied" });
    await google.settled();
    expect(pick.state()).toEqual({ state: "failed", why: "closed" });
    await back((await pick.begin()).address, []);
    expect(pick.state()).toEqual({ state: "failed", why: "none" });
    // Somebody who does not know the state changes nothing.
    url = new URL((await pick.begin()).address);
    expect((await visitCallback(url.searchParams.get("redirect_uri")!, { state: "guess", code: "code", picked_file_ids: "file-plan" })).status).toBe(400);
    expect(pick.state()).toMatchObject({ state: "waiting" });
    pick.stop();
    expect(pick.state()).toEqual({ state: "failed", why: "stopped" });
    await google.settled();
    const short = new DrivePick(google, files, 20);
    await short.begin(); await google.settled();
    await expect.poll(() => short.state()).toEqual({ state: "failed", why: "late" });
    expect(files.count()).toBe(0);
  });

  it("does not start without Drive, and ends with the connection", async () => {
    const pick = new DrivePick(google, files);
    await expect(pick.begin()).rejects.toThrow(/Connect Google Drive/);
    await connect("gmail", "1000");
    await expect(pick.begin()).rejects.toThrow(/Connect Google Drive/);
    expect(pick.state()).toBeUndefined();
    await connect("drive", "1000");
    const { address } = await pick.begin();
    await google.disconnect();
    await google.settled();
    expect(pick.state()).toMatchObject({ state: "failed" });
    await expect(back(address, ["file-plan"])).rejects.toThrow();
    expect(files.count()).toBe(0);
  });

  it("keeps nothing when the workspace went into private mode meanwhile, or when Drive fails on the way", async () => {
    await connect("drive", "1000");
    let current = true;
    const pick = new DrivePick(google, files), first = await pick.begin(() => current);
    current = false;
    expect((await back(first.address, ["file-plan"])).text).toContain("No file was added");
    expect(pick.state()).toEqual({ state: "failed", why: "failed" });
    readable["1000"]!["file-broken"] = { get name(): string { throw new Error("synthetic"); }, mimeType: "text/plain" };
    await back((await pick.begin()).address, ["file-plan", "file-broken"]);
    expect(pick.state()).toEqual({ state: "failed", why: "failed" });
    expect(files.count()).toBe(0);
  });

  it("does not go over the most files that a workspace keeps, and drops none for a new one", async () => {
    await connect("drive", "1000");
    for (let n = 0; n < PICKED_DRIVE_FILE_LIMITS.maxFiles - 1; n++) files.pick({ fileId: `before-${n}` });
    const pick = new DrivePick(google, files);
    await back((await pick.begin()).address, ["file-plan", "file-list"]);
    expect(pick.state()).toEqual({ state: "done", added: 1, unread: 0, over: 1 });
    expect(files.has("before-0")).toBe(true);
    // The tokens of the pick are nowhere: the one that is kept is the one of the sign-in.
    expect(await new Credentials(dir, CONNECTOR_CREDENTIALS_FOLDER).get(connectorCredentialName(google.accountId, "google-tokens"))).toContain("fake-access-2-");
  });
});
