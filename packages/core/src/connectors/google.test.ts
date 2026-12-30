import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { Credentials } from "../security/credentials.js";
import { CONNECTOR_CREDENTIALS_FOLDER, GoogleConnection, GoogleError, GoogleSignInNeeded, scopesToAsk } from "./google.js";
import { ConnectionGrants } from "./connectionGrants.js";
import { PickedDriveFiles } from "./pickedDriveFiles.js";
import { clearRestoredConnectors } from "./connectorStore.js";
import { CLIENT_ID, CLIENT_SECRET, FakeGoogle, visitCallback } from "./google.testServer.js";

const GMAIL_READ = "https://www.googleapis.com/auth/gmail.readonly";

let dir: string, db: OneDb, fake: FakeGoogle, credentials: Credentials, google: GoogleConnection;
let clock = 1_780_000_000_000;
const now = () => clock;

const client = { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET };
const tokensOf = async () => JSON.parse(await credentials.get("google-tokens") ?? "null") as { access: string; refresh?: string; scopes: string[]; expiresAt?: number; renewAt?: number } | null;

/** What the browser does: open the consent address, come back with a code for its PKCE challenge. */
async function browserSignIn(start: { address?: string }, scopes?: string[]): Promise<{ redirect: string; state: string; code: string }> {
  expect(start.address).toBeDefined();
  const address = new URL(start.address!);
  const redirect = address.searchParams.get("redirect_uri")!, state = address.searchParams.get("state")!;
  const code = fake.grant(address.searchParams, scopes);
  return { redirect, state, code };
}

async function signIn(scopes?: string[]): Promise<void> {
  const start = await google.beginSignIn({ serviceId: "gmail" });
  const { redirect, state, code } = await browserSignIn(start, scopes);
  const back = await visitCallback(redirect, { state, code });
  expect(back.status).toBe(200);
  expect(back.text).toContain("You are signed in");
  await google.settled();
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-google-"));
  db = new OneDb({ workspaceDir: dir });
  fake = new FakeGoogle();
  await fake.listen();
  credentials = new Credentials(dir, CONNECTOR_CREDENTIALS_FOLDER);
  google = new GoogleConnection(db, credentials, { endpoints: fake.endpoints, now });
});

afterEach(async () => {
  await google.close();
  await fake.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("the Google account: the user's own client", () => {
  it("saves the OAuth client in Credentials and never in the database", async () => {
    await expect(google.saveClient({ clientId: " has a space " })).rejects.toThrow(/client ID/);
    await expect(google.saveClient({ clientId: "x".repeat(2001) })).rejects.toThrow(/client ID/);
    await expect(google.saveClient({ clientId: CLIENT_ID, clientSecret: "has a space" })).rejects.toThrow(/client secret/);
    expect(await google.client()).toBeUndefined();
    expect(google.store.account("google")).toBeUndefined();

    expect(await google.saveClient(client)).toEqual(client);
    expect(await google.client()).toEqual(client);
    expect(google.store.account("google")).toMatchObject({ state: "configured" });
    expect(JSON.parse((await credentials.get("google-client"))!)).toEqual(client);
    const files = [db.dbPath, `${db.dbPath}-wal`].filter((path) => existsSync(path)).map((path) => readFileSync(path).toString("latin1")).join("");
    expect(files.includes(CLIENT_SECRET)).toBe(false);
    // The same client again changes nothing; a client without a secret is taken too.
    await google.saveClient(client);
    expect(google.store.account("google")?.state).toBe("configured");
    await google.saveClient({ clientId: "123-other.apps.googleusercontent.com" });
    expect(await google.client()).toEqual({ clientId: "123-other.apps.googleusercontent.com" });
  });

  it("refuses a capability that this build does not build, and a sign-in before a client is saved", async () => {
    await expect(google.beginSignIn({ serviceId: "gmail" })).rejects.toThrow(/client ID first/);
    await google.saveClient(client);
    await expect(google.beginSignIn({ serviceId: "gmail", capabilities: ["send"] })).rejects.toThrow(/Gmail send is not available in this build/);
    await expect(google.beginSignIn({ serviceId: "gmail", capabilities: ["write"] })).rejects.toThrow(/Gmail write is not available in this build/);
    await expect(google.beginSignIn({ serviceId: "chat" })).rejects.toThrow(/Google Chat read is not available in this build/);
    await expect(google.beginSignIn({ serviceId: "keep" })).rejects.toThrow(/no service called keep/);
    await expect(google.beginSignIn({ serviceId: "gmail", capabilities: [] })).rejects.toThrow(/at least one capability/);
    expect(google.store.service("google", "gmail")?.state).toBe("discovered");
  });
});

describe("the Google account: sign-in", () => {
  beforeEach(async () => { await google.saveClient(client); });

  it("asks Google with PKCE, a loopback redirect and only the Gmail read scope", async () => {
    const start = await google.beginSignIn({ serviceId: "gmail" });
    const address = new URL(start.address!);
    expect(address.origin + address.pathname).toBe(`${fake.origin}/o/oauth2/v2/auth`);
    const params = address.searchParams;
    expect(params.get("client_id")).toBe(CLIENT_ID);
    expect(params.get("response_type")).toBe("code");
    expect(params.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(params.get("scope")).toBe(`openid email ${GMAIL_READ}`);
    expect(params.get("code_challenge_method")).toBe("S256");
    expect(params.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(params.get("state")).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(params.get("access_type")).toBe("offline");
    expect(params.has("include_granted_scopes")).toBe(false);
    expect(params.get("prompt")).toBe("consent");
    // Never the broad scope that allows permanent deletion.
    expect(params.get("scope")).not.toContain("mail.google.com");
    expect(start.scopes).toEqual(["openid", "email", GMAIL_READ]);
    expect(start.host).toBe(new URL(fake.origin).host);
    expect(google.store.service("google", "gmail")?.state).toBe("configured");
    google.cancel();
    await google.settled();
  });

  it("finishes: tokens go to Credentials only, the account is authenticated and the service has the granted scope", async () => {
    await signIn();
    expect(google.store.account("google")).toMatchObject({ state: "authenticated", account: "owner@example.com" });
    expect(google.store.service("google", "gmail")).toMatchObject({ state: "authenticated", scopes: [GMAIL_READ], enabled: { read: true, write: false, send: false } });
    const tokens = (await tokensOf())!;
    expect(tokens.access).toMatch(/^ya29\./);
    expect(tokens.refresh).toMatch(/^1\/\/fake-refresh-/);
    expect(tokens.scopes).toEqual(["openid", "email", GMAIL_READ]);
    expect(tokens.expiresAt).toBe(clock + 3600 * 1000);
    expect(tokens.renewAt).toBe(clock + 3600 * 1000 - 60_000);

    const exchange = fake.requests.find((request) => request.url.pathname === "/token")!;
    expect(exchange.form.get("grant_type")).toBe("authorization_code");
    expect(exchange.form.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(exchange.form.get("client_id")).toBe(CLIENT_ID);
    expect(exchange.form.get("client_secret")).toBe(CLIENT_SECRET);
    expect(exchange.form.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    const userinfo = fake.requests.find((request) => request.url.pathname === "/userinfo")!;
    expect(userinfo.auth).toBe(`Bearer ${tokens.access}`);

    // Nothing of the tokens is in the database or its write-ahead log.
    const files = [db.dbPath, `${db.dbPath}-wal`].filter((path) => existsSync(path)).map((path) => readFileSync(path).toString("latin1")).join("");
    expect(files.includes(tokens.access)).toBe(false);
    expect(files.includes(tokens.refresh!)).toBe(false);
    expect(JSON.stringify(db.sqlite.prepare("SELECT * FROM connector_services").all())).not.toContain(tokens.access.slice(0, 20));
  });

  it("asks nothing at Google again when the scopes are already granted", async () => {
    await signIn();
    const before = fake.requests.length;
    const again = await google.beginSignIn({ serviceId: "gmail" });
    expect(again).toEqual({ scopes: [] });
    expect(fake.requests.length).toBe(before);
    expect(google.store.service("google", "gmail")?.state).toBe("authenticated");
    expect(google.store.service("google", "gmail")?.enabled.read).toBe(true);
  });

  it("requests the full same-account scope set for installed-app consent", async () => {
    // As if the account had signed in before with the identity scopes only.
    await credentials.add("google-tokens", JSON.stringify({ access: "ya29.earlier-access-token", refresh: "1//earlier-refresh-token", subject: "1000", scopes: ["openid", "email"], expiresAt: clock + 3600_000, renewAt: clock + 3540_000 }));
    await credentials.add("google-account-subject", "1000");
    expect(scopesToAsk(["openid", "email", GMAIL_READ], ["openid", "email"])).toEqual([GMAIL_READ]);
    const start = await google.beginSignIn({ serviceId: "gmail" });
    const address = new URL(start.address!);
    expect(address.searchParams.get("scope")).toBe(`openid email ${GMAIL_READ}`);
    expect(address.searchParams.has("include_granted_scopes")).toBe(false);
    const { redirect, state, code } = await browserSignIn(start, ["openid", "email", GMAIL_READ]);
    expect((await visitCallback(redirect, { state, code })).status).toBe(200);
    await google.settled();
    expect(google.store.service("google", "gmail")).toMatchObject({ state: "authenticated", scopes: [GMAIL_READ] });
    expect((await tokensOf())?.scopes).toEqual(["openid", "email", GMAIL_READ]);
  });

  it("ignores a callback with another state, and shows why a declined or broken sign-in did not finish", async () => {
    const start = await google.beginSignIn({ serviceId: "gmail" });
    const address = new URL(start.address!);
    const redirect = address.searchParams.get("redirect_uri")!, state = address.searchParams.get("state")!;
    const code = fake.grant(address.searchParams);

    const wrong = await visitCallback(redirect, { state: "some-other-state", code });
    expect(wrong.status).toBe(400);
    expect(wrong.text).toContain("does not wait for this sign-in");
    expect(google.store.service("google", "gmail")?.state).toBe("configured");

    const declined = await visitCallback(redirect, { state, error: "access_denied" });
    expect(declined.status).toBe(200);
    expect(declined.text).toContain("did not work");
    await google.settled();
    expect(google.store.service("google", "gmail")).toMatchObject({ state: "error", lastError: "The sign-in was declined at Google." });
    expect(google.store.account("google")?.state).toBe("configured");
    expect(await tokensOf()).toBeNull();

    // A code that Google does not know: the exchange fails and the page says so.
    const second = await google.beginSignIn({ serviceId: "gmail" });
    const secondAddress = new URL(second.address!);
    const failed = await visitCallback(secondAddress.searchParams.get("redirect_uri")!, { state: secondAddress.searchParams.get("state")!, code: "unknown-code" });
    expect(failed.status).toBe(200);
    expect(failed.text).toContain("did not work");
    await google.settled();
    expect(google.store.service("google", "gmail")?.state).toBe("error");
    expect(google.store.service("google", "gmail")?.lastError).toMatch(/refused the sign-in/);
    expect(await tokensOf()).toBeNull();
  });

  it("ends a waiting sign-in when cancelled or when another one starts", async () => {
    const first = new URL((await google.beginSignIn({ serviceId: "gmail" })).address!);
    expect(google.cancel()).toBe(true);
    expect(google.cancel()).toBe(false);
    await google.settled();
    await expect(visitCallback(first.searchParams.get("redirect_uri")!, { state: first.searchParams.get("state")!, code: "x" })).rejects.toThrow();

    await google.beginSignIn({ serviceId: "gmail" });
    const third = await google.beginSignIn({ serviceId: "gmail" });
    expect(third.address).toBeDefined();
    google.cancel();
    await google.settled();
    expect(google.store.service("google", "gmail")?.state).toBe("configured");
  });

  it("lets only one of two beginnings wait for the browser", async () => {
    const both = await Promise.allSettled([google.beginSignIn({ serviceId: "gmail" }), google.beginSignIn({ serviceId: "gmail" })]);
    expect(both.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = both.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(String(rejected.reason)).toMatch(/sign-in was ended/);
    google.cancel();
    await google.settled();
  });
});

describe("the Google account: tokens, renewal and disconnect", () => {
  beforeEach(async () => {
    await google.saveClient(client);
    await signIn();
  });

  it("hands out the access token while it is good, and renews it with the refresh token when due", async () => {
    const first = (await tokensOf())!;
    expect(await google.accessToken()).toBe(first.access);
    expect(fake.requests.filter((request) => request.form.get("grant_type") === "refresh_token")).toHaveLength(0);

    clock += 3600 * 1000 - 30_000;
    const renewed = await google.accessToken();
    expect(renewed).not.toBe(first.access);
    const calls = fake.requests.filter((request) => request.form.get("grant_type") === "refresh_token");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.form.get("refresh_token")).toBe(first.refresh);
    expect(calls[0]!.form.get("client_id")).toBe(CLIENT_ID);
    expect(calls[0]!.form.get("client_secret")).toBe(CLIENT_SECRET);
    expect(await tokensOf()).toMatchObject({ access: renewed, refresh: first.refresh });
    expect((await tokensOf())!.renewAt).toBe(clock + 3600 * 1000 - 60_000);
  });

  it("keeps the refresh token that Google sends anew, and keeps the old one when Google sends none", async () => {
    const first = (await tokensOf())!;
    fake.rotateRefresh = true;
    clock += 3600 * 1000;
    await google.accessToken();
    const rotated = (await tokensOf())!;
    expect(rotated.refresh).not.toBe(first.refresh);
    expect(rotated.refresh).toMatch(/^1\/\/fake-refresh-/);
    expect(rotated.access).not.toBe(first.access);
  });

  it("ends the sign-in when Google refuses the renewal for good", async () => {
    fake.refreshFailure = "invalid_grant";
    clock += 3600 * 1000;
    await expect(google.accessToken()).rejects.toThrow(GoogleSignInNeeded);
    expect(await tokensOf()).toBeNull();
    expect(google.store.account("google")).toMatchObject({ state: "needs_reauth", lastError: expect.stringMatching(/invalid_grant/) });
    expect(google.store.service("google", "gmail")).toMatchObject({ state: "needs_reauth" });
    await expect(google.accessToken()).rejects.toThrow(/not connected/i);
  });

  it("keeps the tokens and the state when the renewal only could not be reached for now", async () => {
    fake.refreshFailure = "temporarily_unavailable";
    fake.refreshStatus = 503;
    const before = (await tokensOf())!;
    clock += 3600 * 1000;
    await expect(google.accessToken()).rejects.toThrow(/temporarily_unavailable|HTTP 503/);
    expect(await tokensOf()).toEqual(before);
    expect(google.store.account("google")?.state).toBe("authenticated");
  });

  it("revokes the tokens at Google on disconnect, deletes them here, and clears the row", async () => {
    const tokens = (await tokensOf())!;
    const result = await google.disconnect();
    expect(result).toEqual({ revoked: true });
    expect(fake.revoked.sort()).toEqual([tokens.access, tokens.refresh!].sort());
    expect(await tokensOf()).toBeNull();
    expect(google.store.account("google")?.state).toBe("revoked");
    expect(google.store.service("google", "gmail")).toMatchObject({ state: "revoked", scopes: [], enabled: { read: false, write: false, send: false } });
    expect(await google.disconnect()).toEqual({ revoked: false });
    await expect(google.accessToken()).rejects.toThrow(/not connected/i);
  });

  it("still forgets the tokens here when Google does not confirm the revocation", async () => {
    fake.revokeStatus = 400;
    const result = await google.disconnect();
    expect(result).toEqual({ revoked: false });
    expect(await tokensOf()).toBeNull();
    expect(google.store.account("google")?.state).toBe("revoked");
  });

  it("ends the connection made with the old client when the user saves another one", async () => {
    const tokens = (await tokensOf())!;
    await google.saveClient({ clientId: "999-other.apps.googleusercontent.com", clientSecret: "GOCSPX-other-secret" });
    expect(fake.revoked.sort()).toEqual([tokens.access, tokens.refresh!].sort());
    expect(await tokensOf()).toBeNull();
    expect(google.store.account("google")).toMatchObject({ state: "configured" });
    expect(google.store.service("google", "gmail")?.state).toBe("revoked");
  });

  it("drops a renewal that arrives after the user disconnected", async () => {
    const before = (await tokensOf())!;
    clock += 3600 * 1000;
    const outcome = expect(google.accessToken()).rejects.toThrow(GoogleSignInNeeded);
    await google.disconnect();
    await outcome;
    expect(await tokensOf()).toBeNull();
    expect(google.store.account("google")?.state).toBe("revoked");
    expect(fake.revoked).toContain(before.refresh!);
  });

  it("starts over after a restore: with no token on this computer, the connect asks Google again", async () => {
    clearRestoredConnectors(db.sqlite);
    await credentials.delete("google-tokens");
    expect(google.store.account("google")).toBeUndefined();
    expect(google.store.service("google", "gmail")?.state).toBe("discovered");
    await signIn();
    expect(google.store.account("google")?.state).toBe("authenticated");
    expect(google.store.service("google", "gmail")?.state).toBe("authenticated");
  });

  it("reuses a grant that is still on this computer after a restore", async () => {
    clearRestoredConnectors(db.sqlite);
    const before = fake.requests.length;
    const again = await google.beginSignIn({ serviceId: "gmail" });
    expect(again).toEqual({ scopes: [] });
    expect(fake.requests.length).toBe(before);
    expect(google.store.service("google", "gmail")?.state).toBe("authenticated");
  });

  it("connects again after a disconnect", async () => {
    await google.disconnect();
    await expect(google.accessToken()).rejects.toBeInstanceOf(GoogleSignInNeeded);
    await signIn();
    expect(google.store.account("google")?.state).toBe("authenticated");
    expect(google.store.service("google", "gmail")?.state).toBe("authenticated");
    expect((await tokensOf())?.scopes).toContain(GMAIL_READ);
  });
});

it("does not carry a prior account's enabled service, scopes or picked files across another account's consent", async () => {
  await google.saveClient(client);
  await signIn();
  const picked = new PickedDriveFiles(db);
  picked.pick({fileId: "synthetic-a-file", name: "Synthetic A document"});
  const before = await tokensOf();
  fake.email = "different@example.com";
  fake.subject = "2000";
  const start = await google.beginSignIn({serviceId: "calendar"});
  const {redirect, state, code} = await browserSignIn(start);
  const back = await visitCallback(redirect, {state, code});
  expect(back.text).toContain("did not work");
  await google.settled();
  expect(google.store.account("google")?.account).toBe("owner@example.com");
  expect(await tokensOf()).toEqual(before);
  expect(google.store.service("google", "gmail")?.enabled.read).toBe(true);
  expect(google.store.service("google", "calendar")?.enabled.read).toBe(false);
  expect(picked.count()).toBe(1);
});

it("does not use an old credential whose provider identity has never been bound", async () => {
  await google.saveClient(client);
  await credentials.add("google-tokens", JSON.stringify({access: "ya29.legacy-token", scopes: [GMAIL_READ], expiresAt: clock + 3600000}));
  await expect(google.accessToken()).rejects.toBeInstanceOf(GoogleSignInNeeded);
  await expect(google.beginSignIn({serviceId: "gmail"})).rejects.toBeInstanceOf(GoogleSignInNeeded);
  expect(await tokensOf()).not.toBeNull();
  await google.disconnect();
  await signIn();
});

it("does not store a new token when the provider identity cannot be verified", async () => {
  await google.saveClient(client);
  fake.userinfoStatus = 401;
  const start = await google.beginSignIn({serviceId: "gmail"});
  const {redirect,state,code} = await browserSignIn(start);
  expect((await visitCallback(redirect,{state,code})).text).toContain("did not work");
  await google.settled();
  expect(await tokensOf()).toBeNull();
});

it("retains a verified identity when a token ends; re-consent cannot replace it", async () => {
  await google.saveClient(client); await signIn();
  fake.refreshFailure = "invalid_grant";
  clock += 3600001;
  await expect(google.accessToken()).rejects.toBeInstanceOf(GoogleSignInNeeded);
  expect(await tokensOf()).toBeNull();
  fake.subject = "2000"; fake.email = "different@example.com";
  const start = await google.beginSignIn({serviceId: "gmail"});
  const {redirect,state,code} = await browserSignIn(start);
  expect((await visitCallback(redirect,{state,code})).text).toContain("did not work");
  await google.settled();
  expect(await tokensOf()).toBeNull();
  expect(google.store.account("google")?.account).toBe("owner@example.com");
  await google.disconnect();
  await signIn();
  expect(google.store.account("google")?.account).toBe("different@example.com");
});

it("binds by provider subject rather than a mutable email label", async () => {
  await google.saveClient(client); await signIn();
  fake.email = "renamed@example.com";
  const start = await google.beginSignIn({serviceId: "calendar"});
  const {redirect,state,code} = await browserSignIn(start);
  expect((await visitCallback(redirect,{state,code})).text).toContain("You are signed in");
  await google.settled();
  expect(google.store.account("google")?.account).toBe("renamed@example.com");
  const before = await tokensOf();
  fake.subject = "2000";
  const other = await google.beginSignIn({serviceId: "drive"});
  const callback = await browserSignIn(other);
  expect((await visitCallback(callback.redirect,{state:callback.state,code:callback.code})).text).toContain("did not work");
  await google.settled();
  expect(await tokensOf()).toEqual(before);
});

it("clears only the disconnected Google account's selections and grants before another identity can connect", async () => {
  await google.saveClient(client); await signIn();
  const picked=new PickedDriveFiles(db),grants=new ConnectionGrants(db);
  picked.pick({fileId:"synthetic-a-file"});
  grants.grant({agentId:"synthetic-agent",connectorId:"google",serviceId:"gmail",capabilities:["read"]});
  await google.disconnect();
  expect(picked.count()).toBe(0);
  expect(grants.get("synthetic-agent","google","gmail")?.revokedAt).toBeTruthy();
  expect(await credentials.get("google-account-subject")).toBeUndefined();
  fake.subject="2000";fake.email="different@example.com";
  await signIn();
  expect(google.store.account("google")?.account).toBe("different@example.com");
});

it("does not report a missing previously granted scope as present after fresh desktop consent", async () => {
  await google.saveClient(client); await signIn();
  const start = await google.beginSignIn({serviceId:"calendar"});
  expect(start.scopes).toContain(GMAIL_READ);
  const calendarScopes = start.scopes.filter(scope=>scope!==GMAIL_READ);
  const {redirect,state,code} = await browserSignIn(start, calendarScopes);
  expect((await visitCallback(redirect,{state,code})).text).toContain("You are signed in");
  await google.settled();
  expect((await tokensOf())?.scopes).not.toContain(GMAIL_READ);
  expect(google.store.service("google","gmail")?.state).toBe("needs_reauth");
});

it("discards a pending read when the associated Google connection is disconnected", async () => {
  await google.saveClient(client); await signIn();
  let entered!: ()=>void, release!: ()=>void;
  const started=new Promise<void>(resolve=>{entered=resolve}), ready=new Promise<void>(resolve=>{release=resolve});
  fake.on("/synthetic-delayed-read", async()=>{entered();await ready;return {body:{data:"synthetic-old-account"}}});
  const read=google.apiGet(fake.origin+"/synthetic-delayed-read");
  const rejected=expect(read).rejects.toBeInstanceOf(GoogleSignInNeeded);
  await started;
  await google.disconnect();
  release();
  await rejected;
});

it("requires completed local cleanup even when explicit disconnect was interrupted", async () => {
  await google.saveClient(client); await signIn();
  const picked=new PickedDriveFiles(db);picked.pick({fileId:"synthetic-picked"});
  const clear=vi.spyOn(PickedDriveFiles.prototype,"clear").mockImplementationOnce(()=>{throw Error("synthetic storage failure")});
  try { await expect(google.disconnect()).rejects.toThrow(/could not be cleared/); }
  finally {clear.mockRestore();}
  expect(await tokensOf()).toBeNull();
  expect(picked.count()).toBe(1);
  expect(google.currentAccount()?.state).toBe("needs_reauth");
  await google.saveClient(client); // re-saving the same client is not a completed disconnect
  expect(google.currentAccount()?.state).toBe("needs_reauth");
  await expect(google.beginSignIn({serviceId:"gmail"})).rejects.toBeInstanceOf(GoogleSignInNeeded);
  await google.disconnect();
  expect(picked.count()).toBe(0);
  await signIn();
});

it("does not send a pending read when renewal no longer grants the previous scope", async () => {
  await google.saveClient(client); await signIn();
  const refreshed=fake.refreshTokens.get((await tokensOf())!.refresh!)!;
  refreshed.scopes=["openid","email"];
  clock+=3600001;
  fake.on("/synthetic-read",()=>({body:{data:"not requested"}}));
  await expect(google.apiGet(fake.origin+"/synthetic-read")).rejects.toBeInstanceOf(GoogleSignInNeeded);
  expect(fake.requests.some(req=>req.url.pathname==="/synthetic-read")).toBe(false);
  expect(google.store.service("google","gmail")?.state).toBe("needs_reauth");
});

it("removes an optional advanced scope from every stored service when the provider no longer grants it", async () => {
  await google.saveClient(client);
  const driveFile="https://www.googleapis.com/auth/drive.file",driveAll="https://www.googleapis.com/auth/drive.readonly";
  const first=await google.beginSignIn({serviceId:"drive"});
  const callback=await browserSignIn(first,["openid","email",driveFile,driveAll]);
  expect((await visitCallback(callback.redirect,{state:callback.state,code:callback.code})).text).toContain("You are signed in");
  await google.settled();
  expect(google.store.service("google","drive")?.scopes).toContain(driveAll);
  const next=await google.beginSignIn({serviceId:"gmail"});
  const again=await browserSignIn(next,["openid","email",driveFile,GMAIL_READ]);
  expect((await visitCallback(again.redirect,{state:again.state,code:again.code})).text).toContain("You are signed in");
  await google.settled();
  expect(google.store.service("google","drive")?.scopes).toEqual([driveFile]);
  expect(google.store.service("google","drive")?.enabled.read).toBe(true);
});

it("an unverified incremental consent does not revoke the existing shared Google grant",async()=>{
  await google.saveClient(client);await signIn();
  const before=(await tokensOf())!;fake.revokeSharedGrant=true;fake.userinfoStatus=401;
  const revocations=vi.spyOn(google as unknown as {revokeRemote:(...args:unknown[])=>Promise<boolean>},"revokeRemote");
  const next=await google.beginSignIn({serviceId:"calendar"});const {redirect,state,code}=await browserSignIn(next);
  expect((await visitCallback(redirect,{state,code})).text).toContain("did not work");await google.settled();
  await Promise.allSettled(revocations.mock.results.map(result=>result.value));
  expect(await tokensOf()).toEqual(before);expect(fake.revoked).toEqual([]);expect(fake.accessTokens.has(before.access)).toBe(true);expect(fake.refreshTokens.has(before.refresh!)).toBe(true);
  fake.userinfoStatus=200;expect(await google.accessToken()).toBe(before.access);
});

it("cancelling consent after exchange discards it locally without revoking a previously bound grant",async()=>{
  await google.saveClient(client);await signIn();
  const before=(await tokensOf())!;fake.revokeSharedGrant=true;
  const revocations=vi.spyOn(google as unknown as {revokeRemote:(...args:unknown[])=>Promise<boolean>},"revokeRemote");
  let entered!:()=>void,release!:()=>void;const started=new Promise<void>(resolve=>{entered=resolve}),resume=new Promise<void>(resolve=>{release=resolve});
  fake.beforeUserinfo=async()=>{entered();await resume;};
  const next=await google.beginSignIn({serviceId:"calendar"});const {redirect,state,code}=await browserSignIn(next);
  const callback=visitCallback(redirect,{state,code}).catch(()=>undefined);await started;google.cancel();release();await callback;await google.settled();
  await Promise.allSettled(revocations.mock.results.map(result=>result.value));
  expect(await tokensOf()).toEqual(before);expect(fake.revoked).toEqual([]);expect(fake.accessTokens.has(before.access)).toBe(true);expect(fake.refreshTokens.has(before.refresh!)).toBe(true);
});

describe("while the keychain is slow", () => {
  /** Does something once, while the password of this name is being saved. */
  const during = (name: string, work: () => void) => {
    const add = credentials.add.bind(credentials);
    vi.spyOn(credentials, "add").mockImplementation(async (saved, value) => { if (saved === name) { work(); work = () => {}; } await new Promise(setImmediate); await add(saved, value); });
  };

  it.each(["google-account-subject", "google-tokens"])("a sign-in that is cancelled while %s is saved leaves nothing behind, and what was there before stays", async (name) => {
    await google.saveClient(client);
    const attempt = async () => {
      const { redirect, state, code } = await browserSignIn(await google.beginSignIn({ serviceId: "gmail" }));
      const answer = await visitCallback(redirect, { state, code });
      await google.settled();
      return answer.text;
    };
    during(name, () => google.cancel());
    expect(await attempt()).not.toContain("You are signed in");
    expect([await tokensOf(), await credentials.get("google-account-subject"), google.accountEvidence().bound]).toEqual([null, undefined, false]);
    await signIn();
    const before = await tokensOf();
    google.store.markNeedsReauth("google", "Made up.");
    // Another service, so that there is something to ask at Google.
    const { redirect, state, code } = await browserSignIn(await google.beginSignIn({ serviceId: "contacts" }));
    during(name, () => google.cancel());
    await visitCallback(redirect, { state, code });
    await google.settled();
    expect([await tokensOf(), await credentials.get("google-account-subject")]).toEqual([before, "1000"]);
  });

  it("a disconnect while a new token is saved wins, and nothing uses the old one from the press on", async () => {
    await google.saveClient(client);
    await signIn();
    clock += 2 * 3_600_000;
    let gone: Promise<unknown> | undefined, late: Promise<unknown> | undefined;
    during("google-tokens", () => { gone = google.disconnect(); late = google.accessToken().catch((error: Error) => error); });
    await expect(google.accessToken()).rejects.toThrow("changed");
    expect(await late).toBeInstanceOf(GoogleSignInNeeded);
    await gone;
    expect([await tokensOf(), await credentials.get("google-account-subject"), await credentials.get("google-disconnect-pending"), google.store.account("google")?.state]).toEqual([null, undefined, undefined, "revoked"]);
  });
});
