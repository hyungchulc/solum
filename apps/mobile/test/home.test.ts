// The way in from the network at home, against the real solumd over real TLS. Two addresses of this computer stand for the ones in a network.
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "../../../packages/daemon/src/app";
import { homeCertificate, newHomeKey } from "../../../packages/daemon/src/homeCertificate";
import { readCode } from "../src/phone/code";
import { answerOf, search, type HomeLine } from "../src/phone/home";
import { Handset } from "./world";

const HOME = "127.0.0.2", LATER = "127.0.0.3", failed = (code: string) => Object.assign(new Error(), { code });
const has = await new Promise<boolean>((resolve) => { const probe = net.createServer().once("error", () => resolve(false)).listen(0, HOME, () => probe.close(() => resolve(true))); });
let tried: string[], sent: number, prefix: number, denied: boolean;
/** As the part of the system does it, with the TLS of Node. */
const line: HomeLine = {
  exchange: (to, key, request, connectMs, waitMs) => new Promise((resolve, reject) => {
    tried.push(to);
    if (denied) { reject(failed("ERR_DENIED")); return; }
    const [host, port] = to.split(":"), all: Buffer[] = [], socket = tls.connect({ host, port: Number(port), rejectUnauthorized: false, minVersion: "TLSv1.3" });
    let out = false;
    const over = setTimeout(() => { socket.destroy(); reject(failed("ERR_UNSENT")); }, connectMs), long = setTimeout(() => { socket.destroy(); reject(failed("ERR_BROKEN")); }, connectMs + waitMs);
    socket.on("secureConnect", () => {
      clearTimeout(over);
      if (createHash("sha256").update(socket.getPeerX509Certificate()!.publicKey.export({ type: "spki", format: "der" })).digest("base64url") !== key) { socket.destroy(); reject(failed("ERR_UNSENT")); return; }
      if (!request.length) { socket.destroy(); clearTimeout(long); resolve(new Uint8Array(0)); return; }
      out = true; sent++; socket.write(request);
    }).on("data", (part) => all.push(part)).on("end", () => { clearTimeout(long); resolve(new Uint8Array(Buffer.concat(all))); }).on("error", () => { clearTimeout(over); clearTimeout(long); reject(failed(out ? "ERR_BROKEN" : "ERR_UNSENT")); });
  }),
  networks: async () => [{ address: "127.0.0.9", prefix }],
};

describe("what comes back over the line", () => {
  const bytes = (text: string) => new TextEncoder().encode(text);
  it("is read with its length, in chunks and to the end, and not when it was cut off", async () => {
    const text = async (all: string) => { const { status, headers, text } = answerOf(bytes(all)); return [status, headers.get("ETag"), await text()]; };
    expect(await text("HTTP/1.1 200 OK\r\nETag: \"a\"\r\nContent-Length: 7\r\n\r\n{\"a\":1}")).toEqual([200, "\"a\"", "{\"a\":1}"]);
    expect(await text("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\n{\"a\r\n4\r\n\":1}\r\n0\r\n\r\n")).toEqual([200, null, "{\"a\":1}"]);
    expect(await text("HTTP/1.1 304 Not Modified\r\n\r\n")).toEqual([304, null, ""]);
    expect(await text("HTTP/1.1 200 OK\r\nContent-Length: 6\r\n\r\n강물")).toEqual([200, null, "강물"]);
    for (const cut of ["", "HTTP/1.1 200 OK\r\nContent-", "HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\n{\"a\":1}", "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n9\r\n{\"a", "SSH-2.0\r\n\r\n"]) expect(() => answerOf(bytes(cut)), cut).toThrow();
  });
});

describe("the code of a computer at home", () => {
  const key = "k".repeat(43), secret = "s".repeat(32);
  it("says the numbers and the key, and never leads into the internet", () => {
    expect(readCode(`solum://pair?v=2&home=192.168.1.23:47824&home=10.0.0.5:47824&key=${key}&secret=${secret}`)).toEqual({ home: ["192.168.1.23:47824", "10.0.0.5:47824"], key, secret });
    expect(readCode(`solum://pair?v=1&address=https%3A%2F%2Fa.ts.net%3A9443&home=192.168.1.23:47824&key=${key}&secret=${secret}`)).toEqual({ address: "https://a.ts.net:9443", home: ["192.168.1.23:47824"], key, secret });
    // What it does not understand of the network at home, it leaves out as long as there is an address.
    expect(readCode(`solum://pair?v=1&address=https%3A%2F%2Fa.ts.net%3A9443&home=8.8.8.8:47824&key=${key}&secret=${secret}`)).toEqual({ address: "https://a.ts.net:9443", secret });
    for (const wrong of [`v=2&home=8.8.8.8:47824&key=${key}`, `v=2&home=192.168.1.23:47824`, `v=2&home=192.168.1.300:1&key=${key}`, `v=2&home=evil.example:443&key=${key}`, `v=3&home=192.168.1.23:47824&key=${key}`, `v=2&home=192.168.1.23:47824&key=short`]) expect(readCode(`solum://pair?${wrong}&secret=${secret}`), wrong).toBeNull();
  });
});

describe.runIf(has)("the app in the network at home", () => {
  let folder: string, ctx: SolumContext, server: http.Server, port: number, here: string, handset: Handset, open: boolean;
  const state = () => handset.phone.state, notes = () => ctx.db.listRecords({ type: "note" }).filter(({ properties }) => properties.device).map(({ title }) => title).sort();
  async function app(method: string, route: string, body?: unknown) {
    const response = await fetch(`http://127.0.0.1:${ctx.port}/api/${route}`, { method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1" }, ...(body !== undefined && { body: JSON.stringify(body) }) }), data = await response.json() as any;
    expect(response.status, JSON.stringify(data)).toBe(200);
    return data;
  }
  const letIn = async () => app("POST", "devices/home", { network: (await app("GET", "devices/home")).networks[0].id });
  const quiet = () => vi.waitFor(() => { if (state().sending || state().looking) throw new Error("busy"); }, { timeout: 8_000 });
  async function pair(address?: string) {
    await app("PATCH", "devices", { enabled: true, port, ...(address && { address }) }); await letIn();
    expect(await handset.phone.pair((await app("POST", "devices/code")).code, "Phone")).toBeNull();
    await app("POST", `devices/waiting/${state().asked!.id}`);
    expect(await handset.phone.asks()).toBe("allowed"); await handset.phone.open(); await quiet();
  }
  beforeEach(async () => {
    tried = []; sent = 0; prefix = 24; denied = false; here = HOME; open = false;
    for (const name of ["log", "warn", "error"] as const) vi.spyOn(console, name).mockImplementation(() => {});
    folder = await mkdtemp(path.join(os.tmpdir(), "solum-phone-home-")); await mkdir(path.join(folder, "workspace"));
    port = await new Promise<number>((resolve) => { const probe = net.createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address() as net.AddressInfo; probe.close(() => resolve(port)); }); });
    ctx = await createSolumContext({ workspaceDir: path.join(folder, "workspace"), port: 0 });
    server = createSolumServer(ctx); await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const door = ctx.deviceServer.home;
    door.look = async () => [{ address: here, subnet: "127.0.0.0/24", router: "127.0.0.1", card: "0a:1b:c1:00:01:02" }]; door.addressesNow = () => here;
    await ctx.deviceServer.start();
    // The other way, as Tailscale would be. It is there only when it is open.
    handset = new Handset(path.join(folder, "phone.sqlite"), async (url, { method, headers, body }) => {
      if (!open) throw new TypeError("Network request failed");
      const { pathname, search, host } = new URL(url);
      return new Promise((resolve, reject) => { const req = http.request({ host: "127.0.0.1", port, method, path: pathname + search, agent: false, headers: { ...headers, Host: host } }, (res) => { let raw = ""; res.setEncoding("utf8").on("data", (part) => { raw += part; }).on("end", () => resolve({ status: res.statusCode!, headers: { get: (name) => res.headers[name] as string ?? null }, text: async () => raw })); }); req.on("error", reject).end(body); });
    });
    handset.home = line; await handset.start();
  });
  afterEach(async () => {
    handset.close(); vi.restoreAllMocks();
    await ctx.deviceServer.close(); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); ctx.db.close();
    await rm(folder, { recursive: true, force: true });
  });

  it("is paired without Tailscale, and sends three notes of a walk when it is back, each once", async () => {
    await pair();
    expect(state().computer).toMatchObject({ home: [`${HOME}:${port}`], key: expect.stringMatching(/^[\w-]{43}$/) }); expect(state().computer!.address).toBeUndefined();
    handset.phone.write("At home 강"); await quiet();
    expect(notes()).toEqual(["At home 강"]);
    const { exchange } = line;
    line.exchange = async () => { throw failed("ERR_UNSENT"); };
    for (const text of ["One", "Two", "Three"]) handset.phone.write(text);
    await quiet();
    expect(state()).toMatchObject({ trouble: "unreachable", notes: [{}, {}, {}] });
    await handset.start(); line.exchange = exchange;
    await handset.phone.open(); await quiet();
    expect([notes(), state().notes]).toEqual([["At home 강", "One", "Three", "Two"], []]);
  });

  it("finds the computer again after it got another address, and looks around only once", async () => {
    await pair();
    here = LATER; await ctx.deviceServer.home.watch();
    handset.phone.write("Found"); await quiet();
    await vi.waitFor(() => expect(notes()).toEqual(["Found"]));
    expect(state().computer!.home).toEqual([`${LATER}:${port}`]);
    // Now it is gone.
    await app("PATCH", "devices", { enabled: false }); tried = [];
    handset.phone.write("Later"); await quiet();
    const looked = tried.length;
    await handset.phone.open(); await quiet();
    expect([looked < 260, tried.length - looked < 10, state().trouble]).toEqual([true, true, "unreachable"]);
  }, 30_000);

  it("takes the other way when it is not at home, and learns each from the other", async () => {
    const address = "https://my-mac.tail1234.ts.net:9443";
    await pair(address);
    expect(state().computer).toMatchObject({ address, home: [`${HOME}:${port}`] });
    denied = true; open = true;
    handset.phone.write("On the train"); await quiet();
    expect([notes(), state().denied]).toEqual([["On the train"], true]);
    // For a while it does not knock at home first each time.
    tried = []; handset.phone.write("Still there"); await quiet();
    expect([notes().length, tried]).toEqual([2, []]);
    // The way at home was switched off at the computer.
    await app("DELETE", "devices/home"); await handset.phone.open(); await quiet();
    await vi.waitFor(() => expect(state().computer!.key).toBeUndefined());
    expect(state().computer).toMatchObject({ address });
  });

  it("says nothing to a computer with another key", async () => {
    await pair(); await ctx.deviceServer.close();
    const { cert, key } = homeCertificate(newHomeKey()), heard: string[] = [];
    const other = tls.createServer({ key, cert, minVersion: "TLSv1.3" }, (socket) => socket.on("data", (part) => heard.push(String(part))).on("error", () => {}));
    await new Promise<void>((resolve) => other.listen(port, HOME, resolve));
    sent = 0; prefix = 30;
    handset.phone.write("A secret"); await quiet();
    expect([heard, sent, state().trouble]).toEqual([[], 0, "unreachable"]);
    other.close();
  });

  it("does not look around in a large network", async () => {
    prefix = 16;
    expect([await search(line, { home: [`${HOME}:1`], key: "k" }), tried]).toEqual([undefined, []]);
  });
});
