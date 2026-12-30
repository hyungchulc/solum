import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBackup } from "../backup/backup.js";
import { Outages } from "../connectors/outages.js";
import { OneDb } from "../db/oneDb.js";
import type { Credentials } from "../security/credentials.js";
import { PasswordsLocked } from "../security/passwordGate.js";
import { told } from "../texts.js";
import { updateSettings } from "../settings/settings.js";
import { bearerChallenge } from "./mcpOauth.js";
import { McpError } from "./mcpReach.js";
import { McpServers } from "./mcpServers.js";

let dir: string, db: OneDb, servers: McpServers, stops: (() => void)[];
/** What was asked of the service and of the server, one after the other. */
let log: string[];
/** The service that signs in, and the MCP server. Tests change what they say. */
let service: { origin: string; meta: Record<string, unknown>; lasts?: number; scope?: string; iss?: string | null; error?: string; client: Record<string, unknown>; status: number; rotates: boolean; keeps?: string; hold?: Promise<void>; says: (form: URLSearchParams) => object | undefined; revokes: number };
let server: { url: string; origin: string; about: Record<string, unknown> | null; header?: string; accepts: (token: string) => boolean; wants?: string; echo?: string; hold?: Promise<void>; modern?: boolean; headers: http.IncomingHttpHeaders[]; schema?: object; says?: object; moved?: string };
let valid: Set<string>, refreshes: Set<string>, count: number, codes: Map<string, URLSearchParams>;

const read = async (req: http.IncomingMessage) => { let raw = ""; for await (const chunk of req) raw += String(chunk); return raw; };
async function listen(handler: (req: http.IncomingMessage, res: http.ServerResponse, url: URL, raw: string) => unknown) {
  const made = http.createServer((req, res) => void read(req).then((raw) => handler(req, res, new URL(req.url!, "http://x"), raw)));
  await new Promise<void>((resolve) => made.listen(0, "127.0.0.1", resolve));
  stops.push(() => { made.closeAllConnections(); made.close(); });
  return `http://127.0.0.1:${(made.address() as AddressInfo).port}`;
}
const json = (res: http.ServerResponse, status: number, body: unknown, headers = {}) => res.writeHead(status, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(body));

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum oauth ")); db = new OneDb({ workspaceDir: join(dir, "workspace") }); servers = new McpServers(db);
  stops = []; log = []; valid = new Set(); refreshes = new Set(); codes = new Map(); count = 0;
  const issuer = await listen(async (req, res, url, raw) => {
    const { pathname } = url, form = new URLSearchParams(raw);
    if (pathname === "/.well-known/oauth-authorization-server") return json(res, 200, service.meta);
    if (pathname === "/register") {
      const asked = JSON.parse(raw);
      log.push("register " + JSON.stringify(asked));
      return json(res, 201, { client_id: `app-${++count}`, redirect_uris: asked.redirect_uris, ...service.client });
    }
    if (pathname === "/authorize") {
      const back = new URL(url.searchParams.get("redirect_uri")!), code = `code-${++count}`;
      codes.set(code, url.searchParams);
      for (const [name, value] of Object.entries(service.error ? { error: service.error } : { code })) back.searchParams.set(name, value);
      back.searchParams.set("state", url.searchParams.get("state")!);
      if (service.iss !== null) back.searchParams.set("iss", service.iss ?? service.origin);
      return res.writeHead(302, { Location: back.href }).end();
    }
    if (pathname === "/revoke") { log.push(`revoke ${form.get("token")}`); valid.delete(form.get("token")!); refreshes.delete(form.get("token")!); return service.keeps && form.get("token")!.startsWith(service.keeps) ? json(res, 400, { error: "unsupported_token_type" }) : res.writeHead(service.revokes).end(); }
    if (pathname !== "/token") return res.writeHead(404).end();
    log.push(`token ${form.get("grant_type")} ${req.headers.authorization ?? ""}`.trim());
    const answer = service.says(form);
    if (service.hold) await service.hold;
    if (service.status !== 200) return res.writeHead(service.status, { Location: `${service.origin}/other` }).end();
    if (answer) return json(res, 400, answer);
    const access = `access-${++count}`, refresh = service.rotates ? `refresh-${count}` : undefined;
    valid.add(access);
    if (refresh) { refreshes.add(refresh); refreshes.delete(form.get("refresh_token") ?? ""); }
    json(res, 200, { access_token: access, token_type: "bearer", ...(refresh && { refresh_token: refresh }), ...(service.lasts !== undefined && { expires_in: service.lasts }), ...(service.scope !== undefined && { scope: service.scope }) });
  });
  service = {
    origin: issuer, client: {}, status: 200, rotates: true, revokes: 200, lasts: 3600,
    meta: { issuer, authorization_endpoint: issuer + "/authorize?kind=a", token_endpoint: issuer + "/token", registration_endpoint: issuer + "/register", revocation_endpoint: issuer + "/revoke",
      code_challenge_methods_supported: ["S256"], response_types_supported: ["code"], authorization_response_iss_parameter_supported: true, token_endpoint_auth_methods_supported: ["none", "client_secret_basic", "client_secret_post"] },
    says: (form) => {
      if (form.get("resource") !== server.url) return { error: "invalid_target" };
      if (form.get("grant_type") === "refresh_token") return refreshes.has(form.get("refresh_token")!) ? undefined : { error: "invalid_grant" };
      const asked = codes.get(form.get("code")!);
      codes.delete(form.get("code")!);
      const fits = asked && asked.get("code_challenge_method") === "S256" && asked.get("code_challenge") === createHash("sha256").update(form.get("code_verifier")!).digest("base64url")
        && asked.get("redirect_uri") === form.get("redirect_uri") && asked.get("resource") === form.get("resource");
      return fits ? undefined : { error: "invalid_grant" };
    },
  };
  const origin = await listen(async (req, res, { pathname }, raw) => {
    if (pathname.startsWith("/.well-known/oauth-protected-resource")) return server.about ? json(res, 200, server.about) : res.writeHead(404).end();
    if (pathname !== "/team/mcp") return res.writeHead(404).end();
    const token = req.headers.authorization?.slice(7);
    if (req.method === "DELETE") { log.push(`close ${token}`); return res.writeHead(200).end(); }
    const { id, method, params } = JSON.parse(raw);
    server.headers.push(req.headers);
    log.push(`${method} ${token ?? "nobody"}`);
    if (server.moved) return res.writeHead(307, { Location: server.moved }).end();
    if (!token || !server.accepts(token)) return res.writeHead(401, server.header === "" ? {} : { "WWW-Authenticate": server.header ?? `Bearer realm="x", resource_metadata="${origin}/.well-known/oauth-protected-resource/team/mcp", scope="read"` }).end(server.says && JSON.stringify(server.says));
    if (id === undefined) return res.writeHead(202).end();
    if (method === (server.modern ? "initialize" : "server/discover")) return json(res, 200, { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
    if (method === "tools/call") {
      if (server.wants) return res.writeHead(403, { "WWW-Authenticate": `Bearer error="insufficient_scope", scope="${server.wants}"` }).end();
      if (server.hold) await server.hold;
    }
    if (method === "server/discover") return json(res, 200, { jsonrpc: "2.0", id, result: { supportedVersions: ["2026-07-28"], capabilities: { tools: {} }, _meta: { "io.modelcontextprotocol/serverInfo": { name: `new for ${server.echo ?? "you"}`, version: "2" } } } });
    json(res, 200, { jsonrpc: "2.0", id, result: method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: `for ${server.echo ?? "you"}`, version: "1" } }
      : method === "tools/list" ? { tools: [{ name: "look", description: "Looks", annotations: { readOnlyHint: true }, ...(server.schema && { inputSchema: server.schema }) }] } : { content: [{ type: "text", text: `${params.arguments.at} with ${token}` }] } }, { "Mcp-Session-Id": "s1" });
  });
  server = { origin, url: `${origin}/team/mcp`, about: { resource: `${origin}/team/mcp`, authorization_servers: [issuer], scopes_supported: ["read", "list"] }, accepts: (token) => valid.has(token), headers: [] };
});
afterEach(async () => { await servers.close(); vi.useRealTimers(); for (const stop of stops) stop(); db.close(); rmSync(dir, { recursive: true, force: true }); });

const add = async () => (await servers.add({ name: "Team", url: server.url })).id;
/** What a browser does with an address: it goes there, and follows the way back. */
async function browse(address: string) {
  const there = await fetch(address, { redirect: "manual" }), back = there.headers.get("location")!;
  return { back, answer: await fetch(back) };
}
const settled = (id: string) => vi.waitFor(() => expect(servers.get(id)!.signingIn).toBeUndefined());
async function signIn(id: string, client?: { clientId?: string; clientSecret?: string }) {
  const { address } = (await servers.signIn(id, client))!, { answer } = await browse(address);
  await settled(id);
  return { address: new URL(address), page: await answer.text(), status: answer.status };
}
const folder = () => join(db.workspaceDir, "credentials-mcp"), files = () => (existsSync(folder()) ? readdirSync(folder()) : []);
const kept = () => JSON.parse(readFileSync(join(folder(), files()[0]!), "utf8"));
const asked = (what: string) => log.filter((line) => line.startsWith(what));
/** A lost sign-in would show in a file of the database, too. */
const database = () => JSON.stringify(db.sqlite.prepare("SELECT * FROM mcp_servers").all());

describe("signing in", () => {
  it("adds a server that wants it, signs in through the browser, and keeps the tokens in one file of its own", async () => {
    const added = await servers.add({ name: "Team", url: server.url });
    expect(added).toMatchObject({ tools: [], account: { state: "needed" }, check: { ok: false, error: "This server wants you to sign in." } });
    const { id, offs } = added, ready = (await servers.signIn(id))!, address = new URL(ready.address), values = Object.fromEntries(address.searchParams);
    expect(ready).toMatchObject({ host: new URL(service.origin).host, issuer: service.origin, scopes: ["read"] });
    expect(values).toEqual({ kind: "a", response_type: "code", client_id: "app-1", redirect_uri: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/callback$/), state: expect.stringMatching(/^[\w-]{43}$/),
      code_challenge: expect.stringMatching(/^[\w-]{43}$/), code_challenge_method: "S256", resource: server.url, scope: "read" });
    expect(JSON.parse(asked("register")[0]!.slice(9))).toEqual({ client_name: "Solum", application_type: "native", redirect_uris: [values.redirect_uri], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none", scope: "read" });
    expect(servers.get(id)).toMatchObject({ signingIn: { host: ready.host, until: ready.until }, account: { state: "needed" } });
    expect([asked("token"), files()]).toEqual([[], []]);

    const { answer } = await browse(ready.address);
    expect([answer.status, answer.headers.get("content-security-policy"), answer.headers.get("cache-control"), await answer.text()]).toEqual([200, expect.stringContaining("default-src 'none'"), "no-store", expect.stringContaining("You are signed in.")]);
    await settled(id);
    const now = servers.get(id)!;
    expect(now).toMatchObject({ account: { state: "in", issuer: service.origin, scopes: ["read"], since: expect.any(String) }, check: { ok: true }, tools: [{ name: "look", mode: "off" }], offs: offs + 1, secrets: [] });
    expect(Object.keys(now.account!).sort()).toEqual(["issuer", "scopes", "since", "state"]);
    // Nobody listens there any more.
    await expect(fetch(values.redirect_uri!)).rejects.toThrow();

    const session = await servers.open(id), result = await session.call("look", { at: "home" });
    expect(result).toEqual({ text: "home with [secret]", failed: false });
    const { tokens } = kept();
    expect([tokens.access, tokens.refresh]).toEqual([expect.stringContaining("access-"), expect.stringContaining("refresh-")]);
    expect(files()).toHaveLength(1);
    if (process.platform !== "win32") expect(statSync(join(folder(), files()[0]!)).mode & 0o777).toBe(0o600);
    // Neither here nor in a backup.
    const { name } = await createBackup(db, join(dir, "backups")), all = readdirSync(join(dir, "backups", name), { recursive: true, encoding: "utf8" });
    expect(all.join()).not.toContain("credentials");
    for (const text of [database(), JSON.stringify([now, session.tools, result, db.listAudit({})]), readFileSync(join(dir, "backups", name, "solum.db"), "latin1")]) expect(text).not.toMatch(/access-\d|refresh-\d|code-\d/);
    session.close();
  });

  it("finds the way without a header, and with metadata for the whole host", async () => {
    server.header = "";
    server.about!.resource = server.origin;
    service.says = (form) => (form.get("resource") === server.origin ? undefined : { error: "invalid_target" });
    const id = await add(), { address } = await signIn(id);
    expect([address.searchParams.get("resource"), address.searchParams.get("scope"), servers.get(id)!.account!.state]).toEqual([server.origin, "read list", "in"]);
  });

  it("asks for a refresh token where that is a right of its own, and shows what it really got", async () => {
    service.meta.scopes_supported = ["offline_access", "read"]; service.scope = "read";
    const id = await add(), { address } = await signIn(id);
    expect([address.searchParams.get("scope"), servers.get(id)!.account!.scopes]).toEqual(["read offline_access", ["read"]]);
  });

  it("uses a client ID of the user, with its secret only in the file, also for the next time", async () => {
    delete service.meta.registration_endpoint;
    const id = await add();
    await expect(servers.signIn(id)).rejects.toThrow("lets no app register itself");
    expect(servers.get(id)!.signingIn).toBeUndefined();
    for (const wrong of [{ clientSecret: "made-up secret" }, { clientId: "a\nb" }, { clientId: "me", clientSecret: "short" }]) await expect(servers.signIn(id, wrong)).rejects.toThrow(TypeError);
    const { address } = await signIn(id, { clientId: " mine:1 ", clientSecret: "made-up/secret" });
    expect(address.searchParams.get("client_id")).toBe("mine:1");
    expect(asked("token")).toEqual([`token authorization_code Basic ${Buffer.from("mine%3A1:made-up%2Fsecret").toString("base64")}`]);
    expect([servers.get(id)!.account!.clientId, database().includes("made-up/secret"), kept().client.secret]).toEqual(["mine:1", false, "made-up/secret"]);
    await signIn(id);
    expect(asked("token")).toHaveLength(2);
    expect(new Set(asked("token")).size).toBe(1);
    // It goes to nobody else.
    const other = await listen((_req, res) => json(res, 200, { ...service.meta, issuer: other }));
    server.about!.authorization_servers = [other];
    await expect(servers.signIn(id)).rejects.toThrow("your client ID is for");
    expect(servers.get(id)!.account!.state).toBe("in");
  });

  it("takes a secret that the service gives when Solum registers", async () => {
    service.client = { client_secret: "given-secret", token_endpoint_auth_method: "client_secret_post", client_secret_expires_at: 0 };
    let sent: string | null = "";
    const { says } = service;
    service.says = (form) => { sent = form.get("client_secret"); return says(form); };
    const id = await add();
    await signIn(id);
    expect([sent, servers.get(id)!.account!.state, database().includes("given-secret")]).toEqual(["given-secret", "in", false]);
  });
});

describe("what a sign-in does not go along with", () => {
  it.each([
    ["another issuer in the answer", () => { service.iss = "https://honest.test"; }, "did not come from"],
    ["no issuer, though the service says that it gives one", () => { service.iss = null; }, "did not come from"],
    ["an error by somebody else", () => { service.iss = "https://honest.test"; service.error = "access_denied"; }, "did not come from"],
    ["another issuer, though the service does not say that it gives one", () => { service.iss = service.origin + "/"; delete service.meta.authorization_response_iss_parameter_supported; }, "did not come from"],
    ["a refusal", () => { service.error = "access_denied"; }, "was declined"],
    ["an error with other words in it", () => { service.error = "<b>call 555</b>"; }, "refused the sign-in (?)"],
  ])("%s ends it before the code is used", async (_name, change, message) => {
    change();
    const id = await add(), { page } = await signIn(id), { signInProblem, account } = servers.get(id)!;
    expect([signInProblem!.error, account!.state, asked("token"), files()]).toEqual([expect.stringContaining(message), "needed", [], []]);
    expect(page).toContain("did not work");
    servers.cancelSignIn(id);
    expect(servers.get(id)!.signInProblem).toBeUndefined();
  });

  it("takes an answer without an issuer only from a service that says nothing about it", async () => {
    service.iss = null; delete service.meta.authorization_response_iss_parameter_supported;
    const id = await add();
    await signIn(id);
    expect(servers.get(id)!.account!.state).toBe("in");
  });

  it.each([
    ["no PKCE", () => { delete service.meta.code_challenge_methods_supported; }, "PKCE"],
    ["only plain PKCE", () => { service.meta.code_challenge_methods_supported = ["plain"]; }, "PKCE"],
    ["a service that says that it is another one", () => { service.meta.issuer = "https://honest.test"; }, "another service"],
    ["the same service with a slash more", () => { service.meta.issuer += "/"; }, "another service"],
    ["metadata for another server", () => { server.about!.resource = "https://honest.test/mcp"; }, "for another address"],
    ["metadata for the neighbour", () => { server.about!.resource = `${server.origin}/te`; }, "for another address"],
    ["metadata without a server", () => { delete server.about!.resource; }, "for another address"],
    ["no metadata", () => { server.about = null; }, "does not say where to sign in"],
    ["no service in it", () => { server.about!.authorization_servers = []; }, "does not say where to sign in"],
    ["an address without https", () => { service.meta.token_endpoint = "http://a.test/token"; }, "without https"],
    ["an address that is a script", () => { service.meta.authorization_endpoint = "javascript:alert(1)"; }, "without https"],
    ["an address with a password", () => { service.meta.authorization_endpoint = "https://a:b@a.test/"; }, "cannot use"],
    ["a service without https", () => { server.about!.authorization_servers = ["http://a.test"]; }, "without https"],
    ["an unusable registration", () => { service.client = { redirect_uris: ["https://a.test/"] }; }, "in a way that it cannot use"],
    ["a registration without the secret for it", () => { service.client = { token_endpoint_auth_method: "client_secret_basic" }; }, "in a way that it cannot use"],
    ["an endless answer", () => { service.meta.more = "x".repeat(300_000); }, "too large"],
  ])("%s stops it before the user goes anywhere", async (_name, change, message) => {
    change();
    const id = await add();
    await expect(servers.signIn(id)).rejects.toThrow(McpError);
    await expect(servers.signIn(id)).rejects.toThrow(message);
    expect([asked("token"), files(), servers.get(id)!.signingIn]).toEqual([[], [], undefined]);
  });

  it("a shared host: one server on it gets no token for all of them by itself", async () => {
    // The document is where any user of the host could have put it.
    const place = await listen((_req, res) => json(res, 200, { ...server.about, resource: server.origin }));
    server.header = `Bearer resource_metadata="${place}/mine.json"`;
    await expect(servers.signIn(await add())).rejects.toThrow("for another address");
  });

  it("follows no redirect, neither with the code nor on the way to it", async () => {
    const id = await add();
    service.status = 307;
    await signIn(id);
    expect([servers.get(id)!.signInProblem!.error, asked("token").length, files()]).toEqual([expect.stringContaining("(HTTP 307)"), 1, []]);
    const place = await listen((_req, res) => res.writeHead(302, { Location: `${server.origin}/.well-known/oauth-protected-resource` }).end());
    server.header = `Bearer resource_metadata="${place}/x"`;
    await expect(servers.signIn(id)).rejects.toThrow("does not say where to sign in");
  });

  it.each([{ token_type: "mac" }, { access_token: "ab" }, { access_token: "with space" }, { refresh_token: 5 }])("a token that it cannot use: %j", async (part) => {
    const origin = await listen((_req, res) => json(res, 200, { access_token: "made-up-1", token_type: "Bearer", ...part }));
    service.meta.token_endpoint = `${origin}/token`;
    const id = await add();
    await signIn(id);
    expect([servers.get(id)!.signInProblem!.error, files()]).toEqual([expect.stringContaining("no token that Solum can use"), []]);
  });

  it("is offered only where a token would be safe, and not next to one of the user", async () => {
    server.accepts = () => true;
    const own = await servers.add({ name: "a", url: server.url, secrets: { Authorization: "Bearer made-up" } });
    await expect(servers.signIn(own.id)).rejects.toThrow("only without an access token of your own");
    server.accepts = () => false;
    // As before: it is only saved when the user wants that.
    await expect(servers.add({ name: "b", url: server.url, secrets: { Authorization: "Bearer wrong-one" } })).rejects.toThrow("HTTP 401");
    server.header = "";
    await expect(servers.add({ name: "b", url: server.url, secrets: { "X-Key": "wrong-one" } })).rejects.toThrow("HTTP 401");
    delete server.header;
    const other = await servers.add({ name: "c", url: "http://a.invalid/mcp", keep: true }), off = await add();
    await expect(servers.signIn(other.id)).rejects.toThrow("https");
    servers.setEnabled(off, false);
    await expect(servers.signIn(off)).rejects.toThrow("Switch this server on");
    expect(await servers.signIn("missing")).toBeNull();
  });
});

describe("the way back", () => {
  it("counts once, for exactly its address and state, and no website can end it", async () => {
    const id = await add(), { address } = (await servers.signIn(id))!, back = new URL((await fetch(address, { redirect: "manual" })).headers.get("location")!);
    const to = (change: (url: URL) => void) => { const url = new URL(back); change(url); return url.href; };
    const raw = (path: string, headers: Record<string, string>) => new Promise<number>((resolve, reject) => http.get({ host: "127.0.0.1", port: back.port, path, headers }, (res) => { res.resume(); resolve(res.statusCode!); }).on("error", reject));
    expect(await raw(back.pathname + back.search, { Host: "evil.test" })).toBe(404);
    expect(await raw(back.pathname + back.search, { Host: `localhost:${back.port}` })).toBe(404);
    expect((await fetch(back, { method: "POST" })).status).toBe(404);
    expect((await fetch(to((url) => { url.pathname = "/callback/"; }))).status).toBe(404);
    expect((await fetch(to((url) => { url.searchParams.set("state", "x"); }))).status).toBe(400);
    expect((await fetch(to((url) => { url.searchParams.append("state", "x"); }))).status).toBe(400);
    expect((await fetch(to((url) => { url.searchParams.delete("state"); }))).status).toBe(400);
    expect(asked("token")).toEqual([]);
    updateSettings(db, { general: { language: "ko" } });
    const answers = await Promise.allSettled([fetch(back), fetch(back)]);
    expect(answers.filter((answer) => answer.status === "fulfilled" && answer.value.status === 200)).toHaveLength(1);
    await settled(id);
    expect([servers.get(id)!.account!.state, asked("token").length]).toEqual(["in", 1]);
  });

  it("ends when the time is over", async () => {
    await servers.close();
    servers = new McpServers(db, undefined, 150);
    const id = await add(), { address } = (await servers.signIn(id))!, { searchParams } = new URL(address);
    await settled(id);
    expect(servers.get(id)!.signInProblem!.error).toBe("Nobody came back from the sign-in in time.");
    await expect(fetch(searchParams.get("redirect_uri")!)).rejects.toThrow();
  });

  it.each([
    ["the user calls it off", (id: string) => { servers.cancelSignIn(id); }],
    ["the server is switched off", (id: string) => { servers.setEnabled(id, false); }],
    ["the server is removed", async (id: string) => { await servers.remove(id); }],
    ["the user starts anew", async (id: string) => { await servers.signIn(id); }],
    ["the user signs out", async (id: string) => { await servers.signOut(id); }],
    ["solumd stops", () => servers.close()],
  ])("ends when %s", async (_name, end) => {
    const id = await add(), { address } = (await servers.signIn(id))!, back = (await fetch(address, { redirect: "manual" })).headers.get("location")!;
    await end(id);
    await expect(fetch(back)).rejects.toThrow();
    expect([asked("token"), files(), servers.get(id)?.signInProblem]).toEqual([[], [], undefined]);
  });

  it("throws away tokens that come after it was called off, and has them ended", async () => {
    const id = await add();
    let go!: () => void;
    service.hold = new Promise((resolve) => { go = resolve; });
    const { address } = (await servers.signIn(id))!, page = browse(address);
    await vi.waitFor(() => expect(asked("token")).toHaveLength(1));
    servers.cancelSignIn(id); go();
    expect(await (await page).answer.text()).toContain("did not work");
    await vi.waitFor(() => expect(asked("revoke")).toHaveLength(2));
    expect([files(), servers.get(id)!.account!.state]).toEqual([[], "needed"]);
  });

  it("says why when the server cannot be asked, and stops when the app goes away", async () => {
    const id = await add();
    await expect(servers.signIn(id, {}, AbortSignal.abort(new Error("Gone")))).rejects.toThrow("Gone");
    for (const stop of stops) stop();
    await expect(servers.signIn(id)).rejects.toThrow("Could not reach");
    expect(servers.get(id)!.signingIn).toBeUndefined();
  });
});

describe("the tokens", () => {
  /** As if the time had passed. */
  const later = (change: Record<string, unknown> = { renewAt: 1, endsAt: 1 }) => writeFileSync(join(folder(), files()[0]!), JSON.stringify({ ...kept(), ...change }));
  const ready = async () => { const id = await add(); await signIn(id); log.length = 0; return id; };

  it("are renewed once for everybody, and the old ones go", async () => {
    const id = await ready(), first = kept().tokens, [one, two] = [await servers.open(id), await servers.open(id)];
    later(); log.length = 0;
    const [file] = files();
    const results = await Promise.all([one.call("look", { at: "a" }), two.call("look", { at: "b" }), one.call("look", { at: "c" })]), second = kept().tokens;
    expect(results.map(({ text }) => text)).toEqual(["a with [secret]", "b with [secret]", "c with [secret]"]);
    expect(asked("token")).toEqual(["token refresh_token"]);
    expect(files()).toHaveLength(1); expect(files()).not.toContain(file);
    expect([second.access === first.access, second.refresh === first.refresh, servers.get(id)!.offs]).toEqual([false, false, 1]);
    // A service that gives no new refresh token leaves the old one good.
    service.rotates = false; later();
    await one.call("look", { at: "d" });
    expect([kept().tokens.refresh, asked("token").length]).toEqual([second.refresh, 2]);
    one.close(); two.close();
  });

  it("are renewed when the server does not take them any more, and the call goes once more but no oftener", async () => {
    const id = await ready(), session = await servers.open(id), look = vi.fn();
    valid.clear(); log.length = 0;
    expect((await session.call("look", { at: "x" }, undefined, look)).text).toBe("x with [secret]");
    expect([log.map((line) => line.replace(/\d+$/, "")), look.mock.calls.length]).toEqual([["tools/call access-", "token refresh_token", "tools/call access-"], 2]);
    server.accepts = () => false; log.length = 0;
    await expect(session.call("look", {})).rejects.toThrow("did not accept the sign-in");
    expect([asked("tools/call").length, asked("token").length, servers.get(id)!.account!.state]).toEqual([2, 1, "in"]);
    // Asked again after the wait, right before the second try.
    const stops_ = vi.fn().mockImplementationOnce(() => {}).mockImplementation(() => { throw new Error("Switched off"); });
    log.length = 0;
    await expect(session.call("look", {}, undefined, stops_)).rejects.toThrow("Switched off");
    expect(asked("tools/call")).toHaveLength(1);
  });

  it("are gone when the service says no, and everything stops until the user signs in again", async () => {
    const id = await ready(), session = await servers.open(id);
    later(); refreshes.clear(); log.length = 0;
    await expect(session.call("look", {})).rejects.toThrow(McpError);
    await expect(session.call("look", {})).rejects.toThrow("has ended");
    await expect(servers.open(id)).rejects.toThrow("has ended");
    expect((await servers.refresh(id))!).toMatchObject({ check: { ok: false }, account: { state: "needed", issuer: service.origin }, tools: [{ name: "look" }] });
    expect([log, files()]).toEqual([["token refresh_token"], []]);
    // The bell hears of it, and of the end.
    expect(new Outages(db).list()).toMatchObject([{ source: "mcp", account: id, name: "Team", kind: "tools", cause: "sign_in" }]);
    service.rotates = false;
    await signIn(id);
    expect(new Outages(db).list()).toEqual([]);
    // It gave no refresh token.
    const last = await servers.open(id);
    valid.clear();
    await expect(last.call("look", {})).rejects.toThrow("has ended");
    expect([files(), servers.get(id)!.account!.state]).toEqual([[], "needed"]);
  });

  it("stay when the service only does not answer, and are used as long as they are good", async () => {
    const id = await ready(), session = await servers.open(id), before = kept().tokens;
    service.status = 503;
    later({ renewAt: 1, endsAt: Date.now() + 60_000 });
    expect((await session.call("look", { at: "a" })).failed).toBe(false);
    later();
    await expect(session.call("look", {})).rejects.toThrow("(HTTP 503)");
    expect([kept().tokens, servers.get(id)!.account!.state]).toEqual([before, "in"]);
    service.status = 200;
    expect((await session.call("look", { at: "a" })).failed).toBe(false);
  });

  it("are not lost when the user stops waiting, when solumd stops, or in the moment after they were saved", async () => {
    const id = await ready(), session = await servers.open(id);
    later(); log.length = 0;
    let go!: () => void;
    service.hold = new Promise((resolve) => { go = resolve; });
    const gone = new AbortController(), call = session.call("look", {}, gone.signal), [old] = files();
    await vi.waitFor(() => expect(asked("token")).toHaveLength(1));
    gone.abort(new Error("Enough"));
    await expect(call).rejects.toThrow("Enough");
    const closed = servers.close();
    setTimeout(go, 50);
    await closed;
    const second = kept();
    expect([files().length, files()[0] === old, refreshes.has(second.tokens.refresh), asked("tools/call")]).toEqual([1, false, true, []]);

    // solumd has died after the new file and before the database knew it: the old refresh token is used up.
    const row = db.sqlite.prepare("SELECT account FROM mcp_servers").get()!, account = JSON.parse(row.account as string);
    writeFileSync(join(folder(), "old-one"), JSON.stringify({ ...second, tokens: { access: "access-0", refresh: "refresh-0" } }));
    db.sqlite.prepare("UPDATE mcp_servers SET account = ?").run(JSON.stringify({ ...account, file: "old-one", next: account.file }));
    service.hold = undefined;
    servers = new McpServers(db);
    expect((await (await servers.open(id)).call("look", { at: "a" })).failed).toBe(false);
    expect(files()).toEqual([account.file]);
    // It had only planned to.
    db.sqlite.prepare("UPDATE mcp_servers SET account = ?").run(JSON.stringify({ ...account, next: "never-made" }));
    expect(new McpServers(db).get(id)!.account!.state).toBe("in");
  });

  it("stay when the keychain does not give them out, and signing out does not wait for it", async () => {
    const id = await ready(), { credentials } = servers as unknown as { credentials: Credentials }, before = servers.get(id);
    const get = vi.spyOn(credentials, "get").mockRejectedValue(told(PasswordsLocked, "Solum cannot read its saved passwords, because the keychain is locked. Unlock it, and press “Try again” in the notices."));
    await expect(servers.open(id)).rejects.toThrow("the keychain is locked");
    // A look that failed is no sign-in that ended.
    expect((await servers.refresh(id))!).toMatchObject({ check: { ok: false, error: expect.stringContaining("the keychain is locked") }, account: { state: "in" }, tools: before!.tools });
    get.mockRestore();
    (await servers.open(id)).close();
    let answer!: () => void;
    const asked = new Promise<void>((resolve) => { answer = resolve; }), read = credentials.get.bind(credentials);
    vi.spyOn(credentials, "get").mockImplementation(async (name, signal) => { await asked; return read(name, signal); });
    const out = servers.signOut(id);
    expect(servers.get(id)!.account!.state).toBe("out");
    answer();
    expect([(await out)!.revoked, files()]).toEqual([true, []]);
  });

  it("belong to the address and the service that they were made for", async () => {
    const id = await ready();
    db.sqlite.prepare("UPDATE mcp_servers SET url = ?").run(`${server.origin}/other`);
    log.length = 0;
    // A look at the state reads no token, so the first use finds it out.
    await expect(servers.open(id)).rejects.toThrow("has ended");
    expect(servers.get(id)!.account!.state).toBe("needed");
    expect(log).toEqual([]);
    expect(files()).toEqual([]);
    db.sqlite.prepare("UPDATE mcp_servers SET url = ?").run(server.url);
    expect(servers.get(id)!.account!.state).toBe("needed");
    await signIn(id);
    expect(servers.get(id)!.account!.state).toBe("in");
    // As after a restore, whose file is not in the backup.
    rmSync(join(folder(), files()[0]!));
    expect(servers.get(id)!.account!.state).toBe("needed");
    await expect(servers.open(id)).rejects.toThrow("has ended");
  });

  it("stay when another server is added, and a database from before gets the column", async () => {
    const id = await ready();
    vi.useFakeTimers({ now: Date.now() + 5 * 3_600_000, toFake: ["Date"] });
    server.accepts = () => true;
    await servers.add({ name: "b", url: server.url, secrets: { Authorization: "Bearer made-up" } });
    vi.useRealTimers();
    expect(servers.get(id)!.account!.state).toBe("in");
    db.sqlite.exec("ALTER TABLE mcp_servers DROP COLUMN account");
    expect(new McpServers(db).get(id)).not.toHaveProperty("account");
  });
});

describe("signing out", () => {
  it("ends what runs, forgets the tokens here and there, and nothing goes out until the user is back", async () => {
    const id = await add();
    await signIn(id);
    servers.allow(id, servers.get(id)!.tools[0]!, "free");
    const session = await servers.open(id), grant = servers.grants().chat, { access, refresh } = kept().tokens;
    server.hold = new Promise(() => {});
    const call = session.call("look", {}).then(() => undefined, (error: Error) => error);
    await vi.waitFor(() => expect(asked("tools/call")).toHaveLength(1));
    log.length = 0;
    const out = (await servers.signOut(id))!;
    // It was sent, so nobody knows. That is no McpError.
    const error = await call;
    expect([error!.message, error instanceof McpError]).toEqual([expect.stringContaining("Whether it did something is not known"), false]);
    expect(out).toMatchObject({ revoked: true, server: { account: { state: "out", issuer: service.origin }, tools: [{ mode: "free" }] } });
    expect([asked("revoke").sort(), files(), servers.grants().chat === grant]).toEqual([[`revoke ${access}`, `revoke ${refresh}`], [], false]);
    log.length = 0; server.hold = undefined;
    await expect(session.call("look", {})).rejects.toThrow("signed out");
    await expect(servers.open(id)).rejects.toThrow("You are signed out");
    expect((await servers.refresh(id))!.check).toMatchObject({ ok: false, error: expect.stringContaining("You are signed out") });
    expect(log).toEqual([]);
    // The yes from before does not come back, and what the server says the same stays allowed.
    await signIn(id);
    expect(servers.get(id)).toMatchObject({ account: { state: "in" }, tools: [{ mode: "free" }] });
    expect(servers.grants().chat).not.toBe(grant);
  });

  it("says when the service has not confirmed it", async () => {
    const id = await add();
    await signIn(id);
    service.revokes = 503;
    expect((await servers.signOut(id))!.revoked).toBe(false);
    // Only for one of the two: the other one may still be good there.
    service.revokes = 200;
    for (const kind of ["access", "refresh"]) {
      service.keeps = kind;
      await signIn(id);
      expect((await servers.signOut(id))!.revoked, kind).toBe(false);
    }
    delete service.keeps;
    delete service.meta.revocation_endpoint;
    await signIn(id);
    expect((await servers.signOut(id))!.revoked).toBe(false);
    expect((await servers.signOut(id))!.revoked).toBe(false);
    expect(files()).toEqual([]);
    expect(await servers.signOut("missing")).toBeNull();
  });

  it("wins over new tokens that are on their way", async () => {
    const id = await add();
    await signIn(id);
    const session = await servers.open(id);
    writeFileSync(join(folder(), files()[0]!), JSON.stringify({ ...kept(), renewAt: 1, endsAt: 1 }));
    let go!: () => void;
    service.hold = new Promise((resolve) => { go = resolve; });
    log.length = 0;
    const call = session.call("look", {}).then(() => undefined, (error: Error) => error);
    await vi.waitFor(() => expect(asked("token")).toHaveLength(1));
    const out = servers.signOut(id);
    go(); await out; await call; await servers.close();
    expect([servers.get(id)!.account!.state, files(), asked("tools/call"), valid.size, refreshes.size]).toEqual(["out", [], [], 0, 0]);
  });

  it("ends a held tool call of a server without a stored sign-in when it is removed", async () => {
    // A header of the user's own: there is no OAuth account stored for this server.
    server.accepts = (token) => token === "static";
    const added = await servers.add({ name: "Static", url: server.url, secrets: { Authorization: "Bearer static" } });
    expect(servers.get(added.id)!.account).toBeUndefined();
    servers.allow(added.id, added.tools[0]!, "free");
    const session = await servers.open(added.id);
    let go!: () => void;
    server.hold = new Promise((resolve) => { go = resolve; });
    const call = session.call("look", {}).then(() => undefined, (error: Error) => error);
    await vi.waitFor(() => expect(asked("tools/call")).toHaveLength(1));
    await servers.remove(added.id);
    const outcome = await Promise.race([call, new Promise((resolve) => setTimeout(() => resolve("still waiting"), 400))]);
    go();
    expect(outcome).not.toBe("still waiting");
    expect((outcome as Error).message).toContain("removed meanwhile");
    await servers.close();
    expect([servers.list(), files()]).toEqual([[], []]);
  });

  it("ends a held tool call of a signed-in server when it is removed", async () => {
    const id = await add();
    await signIn(id);
    servers.allow(id, servers.get(id)!.tools[0]!, "free");
    const session = await servers.open(id);
    let go!: () => void;
    server.hold = new Promise((resolve) => { go = resolve; });
    const call = session.call("look", {}).then(() => undefined, (error: Error) => error);
    await vi.waitFor(() => expect(asked("tools/call")).toHaveLength(1));
    await servers.remove(id);
    const outcome = await Promise.race([call, new Promise((resolve) => setTimeout(() => resolve("still waiting"), 400))]);
    go();
    expect(outcome).not.toBe("still waiting");
    expect((outcome as Error).message).toContain("removed meanwhile");
    await servers.close();
    expect([servers.list(), files()]).toEqual([[], []]);
  });

  it("also happens when the server is removed, and a new sign-in ends the use of the old one", async () => {
    const id = await add();
    await signIn(id);
    const session = await servers.open(id), { access } = kept().tokens;
    await signIn(id);
    await expect(session.call("look", {})).rejects.toThrow("signed in anew");
    await vi.waitFor(() => expect(valid.has(access)).toBe(false));
    expect(files()).toHaveLength(1);
    await servers.remove(id);
    await servers.close();
    expect([files(), valid.size]).toEqual([[], 0]);
  });
});

describe("servers of 2026-07-28 and older ones", () => {
  const steps = () => log.map((line) => line.replace(/-\d+$/, ""));
  const later = () => writeFileSync(join(folder(), files()[0]!), JSON.stringify({ ...kept(), renewAt: 1, endsAt: 1 }));

  it("signs in where server/discover wants it, and the token goes along with every request", async () => {
    server.modern = true;
    const id = await add();
    // Nothing older is tried, because that would hide what the server wants.
    expect([servers.get(id)!.account!.state, log]).toEqual(["needed", ["server/discover nobody"]]);
    await signIn(id);
    expect(servers.get(id)!).toMatchObject({ account: { state: "in" }, check: { ok: true, protocolVersion: "2026-07-28", server: { name: "new for you" } } });
    log.length = 0; server.headers.length = 0;
    const session = await servers.open(id), check = vi.fn();
    expect(await session.call("look", { at: "home" }, undefined, check)).toEqual({ text: "home with [secret]", failed: false });
    session.close();
    expect([steps(), check.mock.calls.length]).toEqual([["server/discover access", "tools/list access", "tools/call access"], 1]);
    expect(server.headers.map((headers) => [headers["mcp-method"], headers["mcp-protocol-version"], headers["mcp-session-id"]])).toEqual(["server/discover", "tools/list", "tools/call"].map((method) => [method, "2026-07-28", undefined]));
  });

  it("signs in at an older server, and only then finds out that it is one", async () => {
    const id = await add();
    expect(log).toEqual(["server/discover nobody"]);
    await signIn(id);
    expect(servers.get(id)!.check).toMatchObject({ ok: true, protocolVersion: "2025-06-18", server: { name: "for you" } });
    log.length = 0;
    const session = await servers.open(id);
    expect((await session.call("look", { at: "home" })).failed).toBe(false);
    session.close();
    // It is known by now, so it is not asked again what it is.
    await vi.waitFor(() => expect(steps()).toEqual(["initialize", "notifications/initialized", "tools/list", "tools/call", "close"].map((method) => `${method} access`)));
  });

  it("renews in the middle of calls to a new server, with the same headers and a look at what is allowed before each try", async () => {
    server.modern = true; server.schema = { type: "object", properties: { at: { type: "string", "x-mcp-header": "At" } } };
    const id = await add();
    await signIn(id);
    const session = await servers.open(id), order: string[] = [], check = vi.fn(() => { order.push(...log.splice(0).map((line) => line.replace(/-\d+$/, "")), "check"); });
    log.length = 0; server.headers.length = 0;
    // The server ends it early.
    valid.clear();
    expect((await session.call("look", { at: "home" }, undefined, check)).text).toBe("home with [secret]");
    expect([...order, ...steps()]).toEqual(["check", "tools/call access", "token refresh_token", "check", "tools/call access"]);
    expect(server.headers.map((headers) => [headers["mcp-param-at"], headers["mcp-name"], headers["mcp-protocol-version"]])).toEqual([["home", "look", "2026-07-28"], ["home", "look", "2026-07-28"]]);
    expect(new Set(server.headers.map(({ authorization }) => authorization)).size).toBe(2);
    // Its time is over.
    later(); log.length = 0; order.length = 0;
    await Promise.all([session.call("look", { at: "a" }), session.call("look", { at: "b" })]);
    expect(steps()).toEqual(["token refresh_token", "tools/call access", "tools/call access"]);
    // Switched off while the new token was on its way.
    valid.clear(); log.length = 0;
    const off = vi.fn().mockImplementationOnce(() => {}).mockImplementation(() => { throw new Error("Switched off"); });
    await expect(session.call("look", { at: "home" }, undefined, off)).rejects.toThrow("Switched off");
    expect(steps()).toEqual(["tools/call access", "token refresh_token"]);
    session.close();
  });

  it.each([["", undefined], [", also with words of an old server", { jsonrpc: "2.0", id: null, error: { code: -32601, message: "Method not found" } }]])("a token that server/discover refuses is renewed once, and then it ends there%s", async (_name, says) => {
    server.modern = true;
    const id = await add();
    await signIn(id);
    valid.clear(); log.length = 0; server.says = says;
    (await servers.open(id)).close();
    expect(steps()).toEqual(["server/discover access", "token refresh_token", "server/discover access", "tools/list access"]);
    server.accepts = () => false; log.length = 0;
    await expect(servers.open(id)).rejects.toThrow("The server did not accept the sign-in.");
    expect(steps()).toEqual(["server/discover access", "token refresh_token", "server/discover access"]);
    refreshes.clear(); log.length = 0;
    await expect(servers.open(id)).rejects.toThrow("has ended");
    expect([steps(), servers.get(id)!.account!.state]).toEqual([["server/discover access", "token refresh_token"], "needed"]);
  });

  it("puts no secret into a header, and says that the call did not go out", async () => {
    server.modern = true; server.schema = { type: "object", properties: { at: { type: "string", "x-mcp-header": "At" }, more: { type: "string" } } };
    const id = await add();
    await signIn(id);
    const session = await servers.open(id), { access, refresh } = kept().tokens;
    log.length = 0; server.headers.length = 0;
    for (const at of [access, `é ${refresh}`]) await expect(session.call("look", { at })).rejects.toThrow(McpError);
    expect(log).toEqual([]);
    expect((await session.call("look", { at: "home", more: "x" })).failed).toBe(false);
    expect(server.headers[0]!["mcp-param-at"]).toBe("home");
    session.close();
  });

  it("follows no redirect with the token", async () => {
    server.modern = true;
    const id = await add(), other: unknown[] = [];
    await signIn(id);
    server.moved = await listen((req, res) => { other.push(req.headers); res.writeHead(200).end(); });
    log.length = 0;
    await expect(servers.open(id)).rejects.toThrow("redirected to another address");
    expect([steps(), other]).toEqual([["server/discover access"], []]);
  });
});

it("asks once for more rights, together with the ones from before", async () => {
  const id = await add();
  await signIn(id);
  const session = await servers.open(id);
  server.wants = "write send";
  await expect(session.call("look", {})).rejects.toThrow(McpError);
  expect(servers.get(id)!.account).toMatchObject({ state: "in", more: ["write", "send"] });
  session.close();
  const { address } = await signIn(id);
  expect(address.searchParams.get("scope")).toBe("read write send");
  expect(servers.get(id)!.account).not.toHaveProperty("more");
  // It was asked for, so once more would not help.
  const again = await servers.open(id), error = await again.call("look", {}).catch((failure: Error) => failure);
  expect((error as Error).message).toBe("The server answered with HTTP 403.");
  expect(servers.get(id)!.account).not.toHaveProperty("more");
  // Rights that carry a secret are none.
  server.wants = `x-${kept().tokens.access}`;
  await expect(again.call("look", {})).rejects.toThrow("HTTP 403");
  expect(database()).not.toMatch(/access-\d/);
});

it("takes tokens out of what the server says, also the ones from before", async () => {
  const id = await add();
  await signIn(id);
  const session = await servers.open(id), old = kept().tokens;
  valid.clear();
  expect((await session.call("look", { at: old.access })).text).toBe("[secret] with [secret]");
  expect((await session.call("look", { at: old.refresh })).text).toBe("[secret] with [secret]");
  server.echo = kept().tokens.refresh;
  expect((await servers.refresh(id))!.check.server!.name).toBe("for [secret]");
});

it("reads the challenge of a server", () => {
  expect(bearerChallenge(`Basic realm="a, Bearer b", bearer Realm="x\\"y", resource_metadata = "https://a.test/x?a=1,2", scope="a b", error=invalid_token, scope="c"`)).toEqual({ metadata: "https://a.test/x?a=1,2", scope: "a b", error: "invalid_token" });
  expect(bearerChallenge("Negotiate abc==, Bearer")).toEqual({});
  expect(bearerChallenge(`Bearer scope="a", DPoP scope="b", error="x"`)).toEqual({ scope: "a" });
  for (const header of [null, "", "Basic realm=x", "=,=\"", "\"Bearer\""]) expect(bearerChallenge(header)).toBeUndefined();
});
