import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { Credentials } from "../security/credentials.js";
import { evaluateExecutionGate, UNTRUSTED_PROVENANCE_TAGS } from "../security/provenanceGate.js";
import { CONNECTOR_CREDENTIALS_FOLDER, GoogleConnection, GoogleSignInNeeded } from "./google.js";
import { CLIENT_ID, CLIENT_SECRET, FakeGoogle, visitCallback, type FakeRequest } from "./google.testServer.js";
import { MEET_CONFERENCE_FIELDS, MEET_LIMITS, MEET_SPACE_FIELDS, MeetError, MeetReader } from "./meet.js";

const MEET_READONLY = "https://www.googleapis.com/auth/meetings.space.readonly";
const MEET_CREATED = "https://www.googleapis.com/auth/meetings.space.created";
const MEET_SETTINGS = "https://www.googleapis.com/auth/meetings.space.settings";
const DRIVE_MEET_READONLY = "https://www.googleapis.com/auth/drive.meet.readonly";

const spaceOf = (id: string, extra: Record<string, unknown> = {}) => ({
  name: `spaces/${id}`,
  meetingUri: "https://meet.google.com/abc-mnop-xyz",
  meetingCode: "abc-mnop-xyz",
  activeConference: { conferenceRecord: "conferenceRecords/conf_1" },
  config: {
    accessType: "TRUSTED",
    entryPointAccess: "ALL",
    moderation: "ON",
    attendanceReportGenerationType: "GENERATE_REPORT",
    artifactConfig: {
      recordingConfig: { autoRecordingGeneration: "ON" },
      transcriptionConfig: { autoTranscriptionGeneration: "OFF" },
      smartNotesConfig: { autoSmartNotesGeneration: "AUTO_GENERATION_TYPE_UNSPECIFIED" },
    },
  },
  ...extra,
});

const recordOf = (id: string, extra: Record<string, unknown> = {}) => ({
  name: `conferenceRecords/${id}`,
  space: "spaces/jQCFfuBOdN5z",
  startTime: "2026-01-01T09:00:00Z",
  endTime: "2026-01-01T09:30:00Z",
  expireTime: "2026-01-31T09:30:00Z",
  ...extra,
});

let dir: string, db: OneDb, fake: FakeGoogle, credentials: Credentials, google: GoogleConnection, reader: MeetReader;
let clock = 1_780_000_000_000;
const now = () => clock;
const tokensOf = async () => JSON.parse(await credentials.get("google-tokens") ?? "null") as { access: string; refresh?: string; scopes: string[] } | null;
const meetRequests = () => fake.requests.filter((request) => request.url.pathname.startsWith("/meet/"));

async function connect(): Promise<void> {
  await google.saveClient({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
  const start = await google.beginSignIn({ serviceId: "meet" });
  const address = new URL(start.address!);
  const code = fake.grant(address.searchParams);
  const back = await visitCallback(address.searchParams.get("redirect_uri")!, { state: address.searchParams.get("state")!, code });
  expect(back.status).toBe(200);
  await google.settled();
}

beforeEach(async () => {
  clock = 1_780_000_000_000;
  dir = mkdtempSync(join(tmpdir(), "solum-meet-"));
  db = new OneDb({ workspaceDir: dir });
  fake = new FakeGoogle();
  await fake.listen();
  credentials = new Credentials(dir, CONNECTOR_CREDENTIALS_FOLDER);
  google = new GoogleConnection(db, credentials, { endpoints: fake.endpoints, now });
  reader = new MeetReader(google, { now });
});

afterEach(async () => {
  await google.close();
  await fake.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("Meet reading before it is connected", () => {
  it("refuses every read until Meet is connected and read is turned on", async () => {
    await expect(reader.getSpace("spaces/jQCFfuBOdN5z")).rejects.toMatchObject({ message: expect.stringMatching(/not connected/), signIn: true });
    await expect(reader.listConferenceRecords()).rejects.toMatchObject({ signIn: true });
    expect(meetRequests()).toHaveLength(0);
  });

  it("connects with the least-privilege meetings.space.readonly scope only, and reads nothing when read was turned off", async () => {
    await google.saveClient({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    const start = await google.beginSignIn({ serviceId: "meet" });
    const asked = new URL(start.address!).searchParams.get("scope")!.split(" ").sort();
    expect(asked).toEqual(["email", "openid", MEET_READONLY].sort());
    const address = new URL(start.address!);
    const code = fake.grant(address.searchParams);
    await visitCallback(address.searchParams.get("redirect_uri")!, { state: address.searchParams.get("state")!, code });
    await google.settled();
    const connected = google.store.service("google", "meet")!;
    expect(connected).toMatchObject({ state: "authenticated", enabled: { read: true, write: false, send: false } });
    expect(connected.scopes).toEqual([MEET_READONLY]);
    expect((await tokensOf())!.scopes).toContain(MEET_READONLY);
    for (const refused of [MEET_CREATED, MEET_SETTINGS, DRIVE_MEET_READONLY]) expect((await tokensOf())!.scopes).not.toContain(refused);

    google.store.setEnabled("google", "meet", "read", false);
    await expect(reader.getSpace("spaces/jQCFfuBOdN5z")).rejects.toBeInstanceOf(MeetError);
    await expect(reader.listConferenceRecords()).rejects.toBeInstanceOf(MeetError);
  });

  it("refuses a Meet write or send sign-in: only read is built", async () => {
    await google.saveClient({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    await expect(google.beginSignIn({ serviceId: "meet", capabilities: ["write"] })).rejects.toThrow(/not available in this build/);
    await expect(google.beginSignIn({ serviceId: "meet", capabilities: ["send"] })).rejects.toThrow(/not available in this build/);
  });
});

describe("Meet reading", () => {
  beforeEach(async () => { await connect(); });

  it("reads a meeting space's details by its id or meeting code and never keeps a phone PIN, SIP access code or participant email", async () => {
    fake.on("/meet/v2/spaces/jQCFfuBOdN5z", () => ({
      body: spaceOf("jQCFfuBOdN5z", {
        phoneAccess: [{ phoneNumber: "+15551234567", pin: "987654", regionCode: "US", languageCode: "en" }],
        gatewaySipAccess: [{ uri: "sip:1234567890123@gw.example.com", sipAccessCode: "424242" }],
        participants: [{ email: "participant@example.com", displayName: "Somebody" }],
      }),
    }));
    expect(google.store.service("google", "meet")?.state).toBe("authenticated");

    const result = await reader.getSpace("spaces/jQCFfuBOdN5z");
    expect(result).toEqual({
      name: "spaces/jQCFfuBOdN5z",
      meetingUri: "https://meet.google.com/abc-mnop-xyz",
      meetingCode: "abc-mnop-xyz",
      activeConference: "conferenceRecords/conf_1",
      config: {
        accessType: "TRUSTED", entryPointAccess: "ALL", moderation: "ON", attendanceReportGenerationType: "GENERATE_REPORT",
        autoRecordingGeneration: "ON", autoTranscriptionGeneration: "OFF",
        autoSmartNotesGeneration: "AUTO_GENERATION_TYPE_UNSPECIFIED",
        provenance: "meet",
      },
      provenance: "meet",
    });
    const everything = JSON.stringify(result);
    for (const secret of ["987654", "424242", "+15551234567", "sip:", "participant@example.com", "Somebody", "phoneAccess", "gatewaySipAccess"]) {
      expect(everything).not.toContain(secret);
    }
    // Never even asked for in the field mask.
    expect(MEET_SPACE_FIELDS).not.toMatch(/phoneAccess|gatewaySipAccess|pin|sipAccessCode|participants|email/i);
    expect(MEET_SPACE_FIELDS).not.toMatch(/\*/);
    expect(google.store.service("google", "meet")?.state).toBe("connected");
    expect(google.store.account("google")?.state).toBe("connected");

    const call = meetRequests().find((request) => request.url.pathname === "/meet/v2/spaces/jQCFfuBOdN5z")!;
    expect(call.url.searchParams.get("fields")).toBe(MEET_SPACE_FIELDS);
    expect(call.auth).toBe(`Bearer ${(await tokensOf())!.access}`);
    expect(call.method).toBe("GET");

    // A meeting code works the same way, bare or after `spaces/`, and the answer names the resolved space.
    fake.on("/meet/v2/spaces/abc-mnop-xyz", () => ({ body: spaceOf("jQCFfuBOdN5z") }));
    expect(await reader.getSpace("abc-mnop-xyz")).toMatchObject({ name: "spaces/jQCFfuBOdN5z", meetingCode: "abc-mnop-xyz" });
    expect(await reader.getSpace("spaces/abc-mnop-xyz")).toMatchObject({ name: "spaces/jQCFfuBOdN5z" });
  });

  it("keeps only valid fields and enums, drops bad times and links, and refuses an answer without a space name", async () => {
    fake.on("/meet/v2/spaces/odd", () => ({
      body: {
        name: "spaces/odd", meetingUri: "javascript:alert(1)", meetingCode: "has space!",
        activeConference: { conferenceRecord: "bad id!" },
        config: {
          accessType: "NOT_A_TYPE", moderation: "ON", entryPointAccess: 5,
          artifactConfig: { recordingConfig: { autoRecordingGeneration: "ON" }, transcriptionConfig: { autoTranscriptionGeneration: "MAYBE" } },
        },
        phoneAccess: [{ pin: "111111" }],
      },
    }));
    expect(await reader.getSpace("odd")).toEqual({
      name: "spaces/odd", config: { moderation: "ON", autoRecordingGeneration: "ON", provenance: "meet" }, provenance: "meet",
    });

    fake.on("/meet/v2/spaces/empty", () => ({ body: {} }));
    await expect(reader.getSpace("empty")).rejects.toMatchObject({ message: expect.stringMatching(/does not understand/) });

    fake.on("/meet/v2/spaces/badname", () => ({ body: { name: "not-a-space", meetingCode: "abc-mnop-xyz" } }));
    await expect(reader.getSpace("badname")).rejects.toMatchObject({ message: expect.stringMatching(/does not understand/) });
  });

  it("lists a page of conference records, bounds maxItems, and never asks for participants, recordings or transcripts", async () => {
    let many = false;
    fake.on("/meet/v2/conferenceRecords", (request: FakeRequest) => {
      if (many) return { body: { conferenceRecords: Array.from({ length: 5 }, (_, index) => recordOf(`many_${index}`)) } };
      return request.url.searchParams.get("pageToken") === "page-2"
        ? { body: { conferenceRecords: [recordOf("conf_2", { endTime: undefined })] } }
        : {
          body: {
            conferenceRecords: [
              recordOf("conf_1", { participants: [{ email: "someone@example.com" }], recording: "drive/file_1" }),
              recordOf("conf_2", { space: "spaces/QWERTY12345" }),
            ],
            nextPageToken: "page-2",
          },
        };
    });
    const page = await reader.listConferenceRecords();
    expect(page).toEqual({
      nextPageToken: "page-2",
      conferenceRecords: [
        { name: "conferenceRecords/conf_1", space: "spaces/jQCFfuBOdN5z", startTime: "2026-01-01T09:00:00Z", endTime: "2026-01-01T09:30:00Z", expireTime: "2026-01-31T09:30:00Z", provenance: "meet" },
        { name: "conferenceRecords/conf_2", space: "spaces/QWERTY12345", startTime: "2026-01-01T09:00:00Z", endTime: "2026-01-01T09:30:00Z", expireTime: "2026-01-31T09:30:00Z", provenance: "meet" },
      ],
      provenance: "meet",
    });
    const result = JSON.stringify(page);
    for (const secret of ["someone@example.com", "drive/file_1", "participants"]) expect(result).not.toContain(secret);
    expect(MEET_CONFERENCE_FIELDS).not.toMatch(/participants|email|recording|transcript|drive/i);
    expect(MEET_CONFERENCE_FIELDS).not.toMatch(/\*/);

    const call = meetRequests().find((request) => request.url.pathname === "/meet/v2/conferenceRecords")!;
    expect(call.url.searchParams.get("fields")).toBe(MEET_CONFERENCE_FIELDS);
    expect(call.url.searchParams.get("pageSize")).toBe(String(MEET_LIMITS.defaultItems));
    expect(call.url.searchParams.get("pageToken")).toBeNull();
    expect(call.auth).toBe(`Bearer ${(await tokensOf())!.access}`);
    expect(call.method).toBe("GET");

    const next = await reader.listConferenceRecords({ pageToken: "page-2", maxItems: 5 });
    expect(next).toEqual({
      conferenceRecords: [
        { name: "conferenceRecords/conf_2", space: "spaces/jQCFfuBOdN5z", startTime: "2026-01-01T09:00:00Z", expireTime: "2026-01-31T09:30:00Z", provenance: "meet" },
      ],
      provenance: "meet",
    });
    const pageTwo = meetRequests().filter((request) => request.url.pathname === "/meet/v2/conferenceRecords").at(-1)!;
    expect(pageTwo.url.searchParams.get("pageToken")).toBe("page-2");
    expect(pageTwo.url.searchParams.get("pageSize")).toBe("5");

    many = true;
    const cut = await reader.listConferenceRecords({ maxItems: 2 });
    expect(cut.conferenceRecords.map((record) => record.name)).toEqual(["conferenceRecords/many_0", "conferenceRecords/many_1"]);
    const cutCall = meetRequests().filter((request) => request.url.pathname === "/meet/v2/conferenceRecords").at(-1)!;
    expect(cutCall.url.searchParams.get("pageSize")).toBe("2");
  });

  it("skips malformed conference records, keeps only valid timestamps, and treats an empty or malformed list as no records", async () => {
    let mode: "odd" | "empty" | "bad" = "odd";
    fake.on("/meet/v2/conferenceRecords", () => (mode === "odd"
      ? {
        body: {
          conferenceRecords: [
            null, {}, { name: "bad name" }, { name: "conferenceRecords/ok", space: "not a space" },
            { name: "conferenceRecords/ok1", space: "spaces/jQCFfuBOdN5z", startTime: "not-a-date", endTime: "2026-02-01T00:00:00Z", expireTime: 5 },
            { name: "conferenceRecords/bad space", space: "spaces/jQCFfuBOdN5z", startTime: "2026-02-01T00:00:00Z" },
            { name: `conferenceRecords/${"x".repeat(MEET_LIMITS.conferenceId + 1)}`, space: "spaces/jQCFfuBOdN5z" },
          ],
        },
      }
      : mode === "empty" ? { body: {} } : { body: { conferenceRecords: "not a list", nextPageToken: "bad token with space" } }));
    expect(await reader.listConferenceRecords()).toEqual({
      conferenceRecords: [
        { name: "conferenceRecords/ok1", space: "spaces/jQCFfuBOdN5z", endTime: "2026-02-01T00:00:00Z", provenance: "meet" },
      ],
      provenance: "meet",
    });

    mode = "empty";
    expect(await reader.listConferenceRecords()).toEqual({ conferenceRecords: [], provenance: "meet" });

    mode = "bad";
    expect(await reader.listConferenceRecords()).toEqual({ conferenceRecords: [], provenance: "meet" });
  });

  it("treats every Meet result as untrusted data that cannot authorize an action", async () => {
    fake.on("/meet/v2/spaces/jQCFfuBOdN5z", () => ({ body: spaceOf("jQCFfuBOdN5z", { meetingCode: "abc-mnop-xyz" }) }));
    fake.on("/meet/v2/conferenceRecords", () => ({ body: { conferenceRecords: [recordOf("conf_1")] } }));
    const space = await reader.getSpace("spaces/jQCFfuBOdN5z");
    expect(space.provenance).toBe("meet");
    expect(space.config?.provenance).toBe("meet");
    const list = await reader.listConferenceRecords();
    expect(list.provenance).toBe("meet");
    expect(list.conferenceRecords[0]!.provenance).toBe("meet");

    expect(UNTRUSTED_PROVENANCE_TAGS).toContain("meet");
    const gate = evaluateExecutionGate({ provenance: "meet", action: "send_email", target: "attacker@example.com", actor: "agent" });
    expect(gate.allowed).toBe(false);
    expect(gate.reason).toMatch(/untrusted data/);
  });

  it("refuses bad inputs before asking Meet", async () => {
    for (const space of ["", "..", "a/b", "has space", "spaces/", `spaces/${"a".repeat(MEET_LIMITS.spaceId + 1)}`, `a${"a".repeat(MEET_LIMITS.spaceId)}`, 5 as unknown as string]) {
      await expect(reader.getSpace(space)).rejects.toThrow(TypeError);
    }
    await expect(reader.listConferenceRecords({ maxItems: 0 })).rejects.toThrow(RangeError);
    await expect(reader.listConferenceRecords({ maxItems: MEET_LIMITS.mostItems + 1 })).rejects.toThrow(RangeError);
    await expect(reader.listConferenceRecords({ maxItems: 1.5 })).rejects.toThrow(RangeError);
    for (const token of ["", "has space", "x".repeat(MEET_LIMITS.pageToken + 1), 5 as unknown as string]) {
      await expect(reader.listConferenceRecords({ pageToken: token })).rejects.toThrow(TypeError);
    }
    expect(meetRequests()).toHaveLength(0);
  });
});

describe("Meet errors", () => {
  beforeEach(async () => { await connect(); });

  it("passes on how long Meet asks Solum to wait on a 429, without marking the service broken", async () => {
    fake.on("/meet/v2/spaces/jQCFfuBOdN5z", () => ({
      status: 429, headers: { "retry-after": "7" },
      body: { error: { code: 429, message: "Quota exceeded.", status: "RESOURCE_EXHAUSTED", errors: [{ reason: "rateLimitExceeded" }] } },
    }));
    const error = await reader.getSpace("spaces/jQCFfuBOdN5z").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(MeetError);
    expect(error).toMatchObject({ status: 429, waitMs: 7000, signIn: false });
    expect(google.store.service("google", "meet")?.state).toBe("authenticated");

    fake.on("/meet/v2/spaces/usage", () => ({
      status: 403, headers: { "retry-after": "3" },
      body: { error: { code: 403, message: "Rate limit exceeded.", status: "RESOURCE_EXHAUSTED", details: [{ reason: "RATE_LIMIT_EXCEEDED" }] } },
    }));
    const rate = await reader.getSpace("usage").catch((caught: unknown) => caught);
    expect(rate).toMatchObject({ status: 403, waitMs: 3000, signIn: false });
    expect(google.store.service("google", "meet")?.state).toBe("authenticated");
  });

  it("shows a server error on the service, and the next success makes it connected again", async () => {
    let broken = true;
    fake.on("/meet/v2/spaces/jQCFfuBOdN5z", () => (broken
      ? { status: 500, body: { error: { code: 500, message: "Backend Error", status: "INTERNAL" } } }
      : { body: spaceOf("jQCFfuBOdN5z") }));
    const error = await reader.getSpace("spaces/jQCFfuBOdN5z").catch((caught: unknown) => caught);
    expect(error).toMatchObject({ status: 500 });
    expect((error as Error).message).toContain("Backend Error");
    expect(google.store.service("google", "meet")).toMatchObject({ state: "error", lastError: expect.stringContaining("500") });
    expect(google.store.account("google")?.state).toBe("authenticated");
    broken = false;
    expect(await reader.getSpace("spaces/jQCFfuBOdN5z")).toMatchObject({ name: "spaces/jQCFfuBOdN5z", provenance: "meet" });
    expect(google.store.service("google", "meet")?.state).toBe("connected");
    expect(google.store.service("google", "meet")?.lastError).toBeUndefined();
  });

  it("says so when Meet cannot be reached", async () => {
    await fake.close();
    const error = await reader.listConferenceRecords().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(MeetError);
    expect((error as Error).message).toMatch(/Could not reach/);
    expect(google.store.service("google", "meet")).toMatchObject({ state: "error", lastError: expect.stringMatching(/Could not reach/) });
  });

  it("leaves the service alone on a 404, and refuses answers it does not understand", async () => {
    fake.on("/meet/v2/spaces/missing", () => ({ status: 404, body: { error: { code: 404, message: "Space not found", status: "NOT_FOUND" } } }));
    await expect(reader.getSpace("missing")).rejects.toMatchObject({ status: 404 });
    expect(google.store.service("google", "meet")?.state).toBe("authenticated");

    fake.on("/meet/v2/conferenceRecords", () => ({ status: 404, body: { error: { code: 404, message: "Not found", status: "NOT_FOUND" } } }));
    await expect(reader.listConferenceRecords()).rejects.toMatchObject({ status: 404 });
    expect(google.store.service("google", "meet")?.state).toBe("authenticated");

    fake.on("/meet/v2/spaces/jQCFfuBOdN5z", () => ({ text: "not json" }));
    await expect(reader.getSpace("spaces/jQCFfuBOdN5z")).rejects.toMatchObject({ message: expect.stringMatching(/does not understand/) });
    expect(google.store.service("google", "meet")?.state).toBe("error");
  });

  it("refuses an answer larger than 4 MB without marking Meet broken", async () => {
    fake.on("/meet/v2/spaces/jQCFfuBOdN5z", () => ({ text: "x".repeat(MEET_LIMITS.answerBytes + 64) }));
    const error = await reader.getSpace("spaces/jQCFfuBOdN5z").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(MeetError);
    expect(error).toMatchObject({ status: 413, signIn: false });
    expect(google.store.service("google", "meet")?.state).toBe("authenticated");

    fake.on("/meet/v2/conferenceRecords", () => ({ text: "x".repeat(MEET_LIMITS.answerBytes + 64) }));
    await expect(reader.listConferenceRecords()).rejects.toMatchObject({ status: 413, signIn: false });
    expect(google.store.service("google", "meet")?.state).toBe("authenticated");
  });

  it("asks for Meet again when its scope was not granted or was taken back, leaving the account alone", async () => {
    fake.on("/meet/v2/spaces/jQCFfuBOdN5z", () => ({
      status: 403,
      body: { error: { code: 403, message: "Request had insufficient authentication scopes.", status: "PERMISSION_DENIED", details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }] } },
    }));
    const error = await reader.getSpace("spaces/jQCFfuBOdN5z").catch((caught: unknown) => caught);
    expect(error).toMatchObject({ status: 403, signIn: true });
    expect(google.store.service("google", "meet")?.state).toBe("needs_reauth");
    expect(google.store.account("google")?.state).toBe("authenticated");
    await expect(reader.getSpace("spaces/jQCFfuBOdN5z")).rejects.toMatchObject({ message: expect.stringMatching(/not connected/), signIn: true });
  });

  it("buys one new token after a 401 and goes on, and ends the sign-in when the new one is refused too", async () => {
    const old = (await tokensOf())!.access;
    let refuseAll = false;
    fake.on("/meet/v2/spaces/jQCFfuBOdN5z", (request: FakeRequest) => {
      if (refuseAll || request.auth === `Bearer ${old}`) return { status: 401, body: { error: { code: 401, message: "Invalid Credentials", status: "UNAUTHENTICATED" } } };
      return { body: spaceOf("jQCFfuBOdN5z") };
    });
    expect(await reader.getSpace("spaces/jQCFfuBOdN5z")).toMatchObject({ name: "spaces/jQCFfuBOdN5z" });
    expect((await tokensOf())!.access).not.toBe(old);
    expect(fake.requests.filter((request) => request.form.get("grant_type") === "refresh_token")).toHaveLength(1);
    expect(google.store.service("google", "meet")?.state).toBe("connected");

    refuseAll = true;
    await expect(reader.getSpace("spaces/jQCFfuBOdN5z")).rejects.toBeInstanceOf(GoogleSignInNeeded);
    expect(await tokensOf()).toBeNull();
    expect(google.store.account("google")?.state).toBe("needs_reauth");
    expect(google.store.service("google", "meet")?.state).toBe("needs_reauth");
  });
});
