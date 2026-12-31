import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import type { Notice, PermissionList } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { homeCertificate, newHomeKey } from "./homeCertificate.js";
import { HOME_LIMITS } from "./homeDoor.js";
import { cardsIn, homeNetworks, isWithin, linuxGateways, macGateways, markOf, windowsGateways, type HomeNetwork } from "./homeNetwork.js";
import { INBOX_SERVER_LIMITS } from "./inboxServer.js";

const pinOf = (publicKey: Buffer) => createHash("sha256").update(publicKey).digest("base64url");

describe("the certificate that Solum makes", () => {
  it("is one that OpenSSL reads and checks, without a name of anybody in it, and has the same mark each time", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "solum-certificate-")), file = path.join(dir, "c.pem"), openssl = (...args: string[]) => execFileSync("openssl", args, { encoding: "utf8" });
    try {
      const key = newHomeKey(), { cert, pin } = homeCertificate(key);
      await writeFile(file, cert);
      const text = openssl("x509", "-in", file, "-noout", "-text");
      // OpenSSL ends its lines with \r\n on Windows.
      for (const part of [/Version: 3/, /Issuer: CN ?= ?home\.invalid\r?\n/, /Subject: CN ?= ?home\.invalid\r?\n/, /Not Before: Jan {2}1 00:00:00 2020 GMT/, /Not After ?: Dec 31 23:59:59 9999 GMT/, /NIST CURVE: P-256/, /Basic Constraints: critical\s+CA:FALSE/, /Key Usage: critical\s+Digital Signature\r?\n/, /Extended Key Usage:\s+TLS Web Server Authentication\r?\n/, /DNS:home\.invalid\r?\n/, /ecdsa-with-SHA256/]) expect(text).toMatch(part);
      for (const name of [os.hostname(), os.userInfo().username]) if (name.length > 4) expect(text).not.toContain(name);
      expect(text).not.toMatch(/solum/i);
      expect(openssl("verify", "-x509_strict", "-purpose", "sslserver", "-CAfile", file, file)).toContain("OK");
      const der = execFileSync("openssl", ["pkey", "-pubin", "-outform", "DER"], { input: openssl("x509", "-in", file, "-noout", "-pubkey") });
      expect(pin).toBe(pinOf(der));
      expect([homeCertificate(key).pin === pin, homeCertificate(newHomeKey()).pin === pin]).toEqual([true, false]);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it("is good for a real TLS handshake, also when the device checks all of it", async () => {
    // Often enough that numbers of every length come up in it.
    for (let i = 0; i < 40; i++) {
      const { cert, key, pin } = homeCertificate(newHomeKey()), server = tls.createServer({ key, cert, minVersion: "TLSv1.3" }, (socket) => socket.end("hello"));
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const heard = await new Promise<string>((resolve, reject) => {
        const socket = tls.connect({ port: (server.address() as net.AddressInfo).port, host: "127.0.0.1", servername: "home.invalid", ca: cert }, () => {
          expect([socket.authorized, socket.getProtocol(), pinOf(socket.getPeerX509Certificate()!.publicKey.export({ type: "spki", format: "der" }))]).toEqual([true, "TLSv1.3", pin]);
        });
        socket.setEncoding("utf8").on("data", resolve).on("error", reject);
      });
      expect(heard).toBe("hello");
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe("where a way in from the home network may be", () => {
  const ip = (cidr: string, internal = false) => ({ address: cidr.split("/")[0]!, cidr, netmask: "", family: "IPv4", mac: "", internal }) as os.NetworkInterfaceInfoIPv4;
  it("is a private address with its router, and never a public one, Tailscale, a container or a VPN", () => {
    const interfaces = { lo: [ip("127.0.0.1/8", true)], en0: [ip("192.168.1.23/24")], en1: [ip("203.0.113.9/24")], utun3: [ip("100.101.1.2/32")], utun4: [ip("10.8.0.5/32")], docker0: [ip("172.17.0.1/16")], en5: [ip("10.20.30.40/20")], en6: [ip("172.32.0.5/24")] };
    const gateways = [["192.168.1.1", "en0"], ["203.0.113.1", "en1"], ["100.100.100.100", "utun3"], ["10.8.0.1", "utun4"], ["10.20.16.1", "10.20.30.40"], ["172.32.0.1", "en6"], ["192.168.7.1", "en0"], ["192.168.1.23", "en0"]].map(([router, by]) => ({ router: router!, by: by! }));
    expect(homeNetworks(interfaces, gateways, new Map([["192.168.1.1", "a4:b1:c1:00:01:02"]]))).toEqual([{ address: "10.20.30.40", subnet: "10.20.16.0/20", router: "10.20.16.1" }, { address: "192.168.1.23", subnet: "192.168.1.0/24", router: "192.168.1.1", card: "a4:b1:c1:00:01:02" }]);
    expect(homeNetworks(interfaces, [], new Map())).toEqual([]);
    expect([isWithin("192.168.1.0/24", "::ffff:192.168.1.9"), isWithin("192.168.1.0/24", "192.168.2.9"), isWithin("10.20.16.0/20", "10.20.31.255"), isWithin("192.168.1.0/24", "8.8.8.8"), isWithin("192.168.1.0/24", "fe80::1"), isWithin("192.168.1.0/24")]).toEqual([true, false, true, false, false, false]);
  });

  it("is read from what Linux, macOS and Windows say about themselves", () => {
    expect(linuxGateways("Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT\nwlan0\t00000000\t0101A8C0\t0003\t0\t0\t600\t00000000\t0\t0\t0\nwlan0\t0001A8C0\t00000000\t0001\t0\t0\t600\t00FFFFFF\t0\t0\t0\nwg0\t00000000\t00000000\t0001\t0\t0\t50\t00000000\t0\t0\t0\n")).toEqual([{ by: "wlan0", router: "192.168.1.1" }]);
    expect(macGateways("Routing tables\n\nInternet:\nDestination        Gateway            Flags               Netif Expire\ndefault            192.168.1.1        UGScg                 en0       \ndefault            link#22            UCSIg               utun4       \n127                127.0.0.1          UCS                   lo0       \n192.168.1          link#14            UCS                   en0      !\n")).toEqual([{ by: "en0", router: "192.168.1.1" }]);
    expect(windowsGateways("IPv4-Routentabelle\r\nAktive Routen:\r\n     Netzwerkziel    Netzwerkmaske          Gateway    Schnittstelle Metrik\r\n          0.0.0.0          0.0.0.0      192.168.1.1     192.168.1.23     35\r\n        127.0.0.0        255.0.0.0   Auf Verbindung         127.0.0.1    331\r\nStändige Routen:\r\n          0.0.0.0          0.0.0.0      192.168.9.1  Standard\r\n")).toEqual([{ by: "192.168.1.23", router: "192.168.1.1" }]);
    const card = new Map([["192.168.1.1", "0a:1b:c1:00:01:02"]]);
    expect(cardsIn("IP address       HW type     Flags       HW address            Mask     Device\n192.168.1.1      0x1         0x2         0a:1b:c1:00:01:02     *        wlan0\n192.168.1.7      0x1         0x0         00:00:00:00:00:00     *        wlan0\n")).toEqual(card);
    expect(cardsIn("? (192.168.1.1) at a:1b:c1:0:1:2 on en0 ifscope [ethernet]\n")).toEqual(card);
    expect(cardsIn("? (192.168.1.1) at (incomplete) on en0 ifscope [ethernet]\n").size).toBe(0);
    expect(cardsIn("\r\nSchnittstelle: 192.168.1.23 --- 0x5\r\n  Internetadresse       Physische Adresse     Typ\r\n  192.168.1.1           0a-1b-c1-00-01-02     dynamisch \r\n")).toEqual(card);
  });

  it("is known by the router and not only by its numbers, and nothing tells which network it was", () => {
    const home = { address: "192.168.1.23", subnet: "192.168.1.0/24", router: "192.168.1.1", card: "0a:1b:c1:00:01:02" };
    expect(markOf({ ...home, address: "192.168.1.40" }, "s")).toBe(markOf(home, "s"));
    const marks = [home, { ...home, card: "0a:1b:c1:00:01:03" }, { ...home, card: undefined }, { ...home, router: "192.168.1.254" }, { ...home, subnet: "192.168.0.0/16" }].map((one) => markOf(one, "s"));
    expect(new Set([...marks, markOf(home, "t")]).size).toBe(6);
  });
});

// Two addresses of this computer stand for the ones in a network. Linux and Windows have all of 127.0.0.0/8, macOS only the first.
const HOME = "127.0.0.2", LATER = "127.0.0.3";
const has = await new Promise<boolean>((resolve) => { const probe = net.createServer().once("error", () => resolve(false)).listen(0, HOME, () => probe.close(() => resolve(true))); });
it.runIf(process.platform === "linux")("has the addresses that the tests below need", () => { expect(has).toBe(true); });

describe.runIf(has)("the way in from the home network", () => {
  const AT_HOME: HomeNetwork = { address: HOME, subnet: "127.0.0.0/24", router: "127.0.0.1", card: "0a:1b:c1:00:01:02" }, CAFE: HomeNetwork = { ...AT_HOME, card: "0a:1b:c1:00:01:99" };
  let workspaceDir: string, ctx: SolumContext, server: http.Server, port: number, here: HomeNetwork[], said: string[];
  const door = () => ctx.deviceServer.home;

  async function start(finishRestore = false) {
    ctx = await createSolumContext({ workspaceDir, port: 0, finishRestore });
    server = createSolumServer(ctx);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    door().look = async () => here;
    door().addressesNow = () => JSON.stringify(here.map(({ address }) => address));
    await ctx.deviceServer.start();
  }
  async function stop() {
    await ctx.deviceServer.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    ctx.db.close();
  }
  beforeEach(async () => {
    said = []; here = [AT_HOME];
    for (const name of ["log", "warn", "error"] as const) vi.spyOn(console, name).mockImplementation((...all) => { said.push(all.join(" ")); });
    workspaceDir = path.join(await mkdtemp(path.join(os.tmpdir(), "solum-home-")), "workspace");
    await mkdir(workspaceDir);
    port = await new Promise<number>((resolve) => { const probe = net.createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address() as net.AddressInfo; probe.close(() => resolve(port)); }); });
    await start();
  });
  afterEach(async () => {
    vi.useRealTimers(); vi.restoreAllMocks();
    await stop();
    await rm(path.dirname(workspaceDir), { recursive: true, force: true });
  });

  async function app(method: string, route: string, body?: unknown) {
    const response = await fetch(`http://127.0.0.1:${ctx.port}/api/${route}`, { method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1" }, ...(body !== undefined && { body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() as any };
  }
  const ok = async (...args: Parameters<typeof app>) => { const { status, data } = await app(...args); expect(status, JSON.stringify(data)).toBe(200); return data; };
  const network = async () => (await ok("GET", "devices/home")).networks[0];
  const letIn = async () => ok("POST", "devices/home", { network: (await network()).id });
  const open = async () => { await ok("PATCH", "devices", { enabled: true, port }); return letIn(); };

  /** What a made-up phone keeps: how to reach the computer, by what it knows it, and its token. */
  interface Phone { at: string[]; key: string; token?: string }
  class WrongComputer extends Error {}
  /** As the protocol says: first the key, and only when that is right, the request. */
  async function connect(at: string, key: string, from?: string): Promise<tls.TLSSocket> {
    const [host, where] = at.split(":"), socket = tls.connect({ host, port: Number(where), rejectUnauthorized: false, ...(from && { localAddress: from }) });
    await new Promise<void>((resolve, reject) => socket.once("secureConnect", resolve).once("error", reject).once("close", () => reject(new Error("closed"))));
    if (pinOf(socket.getPeerX509Certificate()!.publicKey.export({ type: "spki", format: "der" })) !== key) { socket.destroy(); throw new WrongComputer("another key"); }
    return socket;
  }
  async function send({ at: [at], key, token }: Phone, method: string, route: string, { body, headers = {}, from }: { body?: unknown; headers?: http.OutgoingHttpHeaders; from?: string } = {}) {
    const socket = await connect(at!, key, from);
    return new Promise<{ status: number; data: any; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
      const req = http.request({ createConnection: () => socket, method, path: route, headers: { Host: at, ...(token && { Authorization: `Bearer ${token}` }), ...headers } }, (res) => {
        let raw = ""; res.setEncoding("utf8").on("data", (chunk) => { raw += chunk; }).on("end", () => resolve({ status: res.statusCode!, headers: res.headers, data: raw ? JSON.parse(raw) : undefined }));
      }).on("error", reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }
  const readCode = async () => { const { searchParams: all } = new URL((await ok("POST", "devices/code")).code); return { v: all.get("v"), address: all.get("address"), at: all.getAll("home"), key: all.get("key")!, secret: all.get("secret")! }; };
  async function pair(may = ["note", "today"]): Promise<Phone & { id: string; token: string }> {
    const { at, key, secret } = await readCode(), { data } = await send({ at, key }, "POST", "/v1/pair", { body: { secret, name: "Phone", may } });
    await ok("POST", `devices/waiting/${data.id}`);
    return { at, key, token: data.token, id: data.id };
  }
  const note = (phone: Phone, text: string, key = text) => send(phone, "POST", "/v1/note", { body: { text, key } });
  const notes = () => ctx.db.listRecords({ type: "note" }).filter(({ properties }) => properties.device).map(({ title }) => title).sort();
  const refused = async (address = HOME, at = port) => { await expect(new Promise((resolve, reject) => { const socket = net.connect(at, address, () => { socket.destroy(); resolve(undefined); }).on("error", reject); })).rejects.toThrow("ECONNREFUSED"); };

  it("pairs a phone without any address of Tailscale, over TLS, with the same yes and the same rights", async () => {
    await open();
    const code = await readCode();
    expect(code).toMatchObject({ v: "2", address: null, at: [`${HOME}:${port}`], key: expect.stringMatching(/^[\w-]{43}$/) });
    const phone: Phone = { at: code.at, key: code.key }, { status, data } = await send(phone, "POST", "/v1/pair", { body: { secret: code.secret, name: "Phone", may: ["note", "today"] } });
    expect([status, data.state]).toEqual([200, "waiting"]);
    phone.token = data.token;
    expect((await note(phone, "too early")).status).toBe(403);
    expect((await ok("GET", "devices")).waiting).toMatchObject([{ id: data.id, check: data.check }]);
    await ok("POST", `devices/waiting/${data.id}`, { may: ["note"] });
    // It hears every way in, so that it also finds one that comes later.
    expect((await send(phone, "GET", "/v1/device")).data).toMatchObject({ state: "allowed", may: ["note"], reach: { home: code.at, key: code.key } });
    expect((await note(phone, "Buy milk")).status).toBe(200); expect((await note(phone, "Buy milk")).status).toBe(200);
    expect(notes()).toEqual(["Buy milk"]);
    expect([(await send(phone, "GET", "/v1/today")).status, (await send(phone, "GET", "/api/bootstrap")).status, (await send(phone, "GET", "/api/devices")).status]).toEqual([403, 404, 404]);
    // Used once, as everywhere.
    expect((await send(phone, "POST", "/v1/pair", { body: { secret: code.secret, name: "Other", may: ["note"] } })).status).toBe(401);
  });

  it("listens nowhere but on this computer until the switch is on, and again after it is off", async () => {
    await refused();
    await ok("PATCH", "devices", { enabled: true, port }); await refused();
    expect((await ok("GET", "devices")).door).not.toHaveProperty("home");
    // To look is no yes, and neither is another network than the one that was shown.
    const { id } = await network(); await refused();
    here = [CAFE]; expect((await app("POST", "devices/home", { network: id })).status).toBe(400); await refused();
    here = [AT_HOME]; expect((await ok("POST", "devices/home", { network: id })).door.home).toEqual({ open: true, at: [`${HOME}:${port}`], networks: [{ id, subnet: AT_HOME.subnet, router: AT_HOME.router, address: HOME, sure: true, yes: true }] });
    // Only the port of the devices, and only that address.
    await refused(LATER); await refused(HOME, ctx.port);
    await ok("DELETE", "devices/home"); await refused();
    // The switch above it closes this way too, and does not bring it back.
    await letIn(); await ok("PATCH", "devices", { enabled: false }); await refused();
    expect((await app("POST", "devices/home", { network: id })).data.error).toBe("First let devices in.");
    await ok("PATCH", "devices", { enabled: true, port }); await refused();
    const response = await fetch(`http://127.0.0.1:${ctx.port}/api/devices/home`); expect(response.status).toBe(403);
  });

  it("gives an old app a code that it can still use, and tells the new one both ways", async () => {
    await open(); const address = "https://my-mac.tail1234.ts.net:9443";
    await ok("PATCH", "devices", { address });
    const code = await readCode();
    expect(code).toMatchObject({ v: "1", address, at: [`${HOME}:${port}`] });
    const { data } = await send(code, "POST", "/v1/pair", { body: { secret: code.secret, name: "Phone", may: ["note"] } }), token = data.token as string;
    await ok("POST", `devices/waiting/${data.id}`);
    // The same token by the other way.
    const other = (route: string, host: string) => new Promise<any>((resolve, reject) => { http.get({ host: "127.0.0.1", port, path: route, agent: false, headers: { Host: host, Authorization: `Bearer ${token}` } }, (res) => { let raw = ""; res.on("data", (chunk) => { raw += chunk; }).on("end", () => resolve({ status: res.statusCode, data: JSON.parse(raw) })); }).on("error", reject); });
    expect((await other("/v1/device", new URL(address).host)).data.reach).toEqual({ address, home: code.at, key: code.key });
    // Each way takes only its own address.
    expect([(await other("/v1/device", `${HOME}:${port}`)).status, (await send({ ...code, token }, "GET", "/v1/device", { headers: { Host: new URL(address).host } })).status]).toEqual([403, 403]);
    // Without this way, all is as it was before there was one.
    await ok("DELETE", "devices/home");
    expect((await ok("POST", "devices/code")).code).toMatch(/^solum:\/\/pair\?v=1&address=https%3A%2F%2Fmy-mac\.tail1234\.ts\.net%3A9443&secret=solum_pair_[\w-]{43}$/);
    expect((await other("/v1/device", new URL(address).host)).data).not.toHaveProperty("reach");
  });

  it("gives another computer that pretends to be this one no token and no text", async () => {
    await open(); const phone = await pair();
    await ok("DELETE", "devices/home");
    // At the same address, with a certificate that looks the same.
    const heard: string[] = [], fake = tls.createServer({ ...homeCertificate(newHomeKey()), minVersion: "TLSv1.3" }, (socket) => { socket.on("data", (chunk) => heard.push(chunk.toString())).on("error", () => {}); });
    await new Promise<void>((resolve) => fake.listen(port, HOME, resolve));
    try {
      await expect(note(phone, "A secret")).rejects.toThrow(WrongComputer);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(heard).toEqual([]);
    } finally { await new Promise((resolve) => fake.close(resolve)); }
    // The queue of the phone goes out when the right one is there again, with the key that it knows.
    await letIn(); expect((await note(phone, "A secret")).status).toBe(200); expect(notes()).toEqual(["A secret"]);
  });

  it("shows who listens in the network no text, no token and not even the certificate", async () => {
    await open(); const phone = await pair(); const wire: Buffer[] = [];
    const between = net.createServer((near) => { const far = net.connect(port, HOME); for (const [one, two] of [[near, far], [far, near]] as const) one.on("data", (chunk) => { wire.push(chunk); two.write(chunk); }).on("close", () => two.destroy()).on("error", () => {}); });
    await new Promise<void>((resolve) => between.listen(port, LATER, resolve));
    try { expect((await send({ ...phone, at: [`${LATER}:${port}`] }, "POST", "/v1/note", { body: { text: "Visit the doctor", key: "k" }, headers: { Host: phone.at[0] } })).status).toBe(200); } finally { await new Promise((resolve) => between.close(resolve)); }
    const all = Buffer.concat(wire).toString("latin1");
    expect(all.length).toBeGreaterThan(500);
    for (const secret of ["doctor", phone.token, "/v1/note", "home.invalid"]) expect(all).not.toContain(secret);
    // Nor does it speak an older TLS, or plain HTTP.
    await expect(new Promise((resolve, reject) => { const socket = tls.connect({ host: HOME, port, rejectUnauthorized: false, maxVersion: "TLSv1.2" }, () => { socket.destroy(); resolve(undefined); }).on("error", reject); })).rejects.toThrow();
    const plain = await new Promise<string>((resolve) => { let raw = ""; const socket = net.connect(port, HOME, () => socket.write(`GET /v1/device HTTP/1.1\r\nHost: ${HOME}:${port}\r\nAuthorization: Bearer ${phone.token}\r\n\r\n`)).on("data", (chunk) => { raw += chunk.toString("latin1"); }).on("error", () => {}).on("close", () => resolve(raw)); });
    expect(plain).not.toContain("HTTP/1.1");
  });

  /** A request of which only the beginning has come. */
  async function slow(phone: Phone, text: string) {
    const socket = await connect(phone.at[0]!, phone.key), body = JSON.stringify({ text, key: text }), heard = { text: "", closed: false };
    socket.on("data", (chunk) => { heard.text += chunk; }).on("error", () => {}).on("close", () => { heard.closed = true; });
    socket.write(`POST /v1/note HTTP/1.1\r\nHost: ${phone.at[0]}\r\nAuthorization: Bearer ${phone.token}\r\nContent-Length: ${body.length}\r\n\r\n${body.slice(0, 10)}`);
    return { heard, finish: () => socket.write(body.slice(10)) };
  }
  const wires = () => [...(door() as any).wires.values()].map(({ device }: any) => device).filter(Boolean).sort();

  it("cuts off a phone that was ended, and everybody when it is switched off, also in the middle of a request", async () => {
    await open(); const lost = await pair(), other = await pair();
    const one = await slow(lost, "From the lost one"), two = await slow(other, "From the other");
    await vi.waitFor(() => expect(wires()).toEqual([lost.id, other.id].sort()));
    await ok("DELETE", `devices/${lost.id}`);
    await vi.waitFor(() => expect(one.heard).toEqual({ text: "", closed: true }));
    two.finish(); await vi.waitFor(() => expect(two.heard.text).toContain("200 OK"));
    expect((await send(lost, "GET", "/v1/device")).status).toBe(401);
    const last = await slow(other, "Too late");
    await vi.waitFor(() => expect(wires()).toEqual([other.id]));
    await ok("DELETE", "devices/home");
    await vi.waitFor(() => expect(last.heard).toEqual({ text: "", closed: true }));
    expect(notes()).toEqual(["From the other"]);
    // On again, it is the same computer for a phone that was paired before.
    await letIn(); expect((await note(other, "Here again")).status).toBe(200);
  });

  it("goes along when the router gives the computer another address", async () => {
    await open(); const phone = await pair(), old = await slow(phone, "In between");
    here = [{ ...AT_HOME, address: LATER }];
    await door().watch();
    await refused(); await vi.waitFor(() => expect(old.heard.closed).toBe(true));
    expect((await ok("GET", "devices")).door.home).toMatchObject({ open: true, at: [`${LATER}:${port}`] });
    // The phone tries the addresses of its network, and goes on only where the key is right.
    const found = { ...phone, at: [`${LATER}:${port}`] }, { data } = await send(found, "GET", "/v1/device");
    expect(data.reach).toEqual({ home: found.at, key: phone.key });
    expect((await note(found, "In between")).status).toBe(200); expect(notes()).toEqual(["In between"]);
    expect((await readCode()).at).toEqual(found.at);
  });

  it("is closed in another network until the user says yes there, also when it has the same numbers", async () => {
    await open(); const phone = await pair(), elsewhere = async () => (await ok("GET", "notices")).notices.filter(({ kind }: Notice) => kind === "devices_elsewhere");
    expect(await elsewhere()).toEqual([]);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    here = [CAFE]; vi.setSystemTime(Date.now() + HOME_LIMITS.everyMs / 6);
    // Nothing of its own has changed, so it is noticed when it looks for the router again.
    for (let i = 0; i < 6; i++) { vi.setSystemTime(Date.now() + HOME_LIMITS.asleepMs - 1_000); await door().watch(); }
    await refused();
    const { door: { home } } = await ok("GET", "devices");
    expect(home).toMatchObject({ open: false, at: [], networks: [{ yes: false, router: CAFE.router }] });
    expect(await elsewhere()).toMatchObject([{ seen: false }]);
    expect((await app("POST", "devices/code")).data.error).toContain("or let them in from your home network");
    // There too, by a yes, and it stays known at home.
    await ok("POST", "devices/home", { network: home.networks[0].id }); expect((await note(phone, "In the café")).status).toBe(200); expect(await elsewhere()).toEqual([]);
    here = [AT_HOME]; await door().watch(true); expect((await note(phone, "At home")).status).toBe(200);
    // In no network at all there is nothing to say.
    here = []; await door().watch(true); await refused(); expect(await elsewhere()).toEqual([]);
    // The end of the switch is the end of every yes.
    here = [CAFE]; await ok("DELETE", "devices/home"); here = [AT_HOME]; await letIn(); here = [CAFE]; await door().watch(true); await refused();
  });

  it("waits for the router after a new address, without calling that another network", async () => {
    await open(); const phone = await pair(); here = [{ ...AT_HOME, address: LATER, card: undefined }];
    await door().watch(); await refused(LATER);
    expect((await ok("GET", "notices")).notices.filter(({ kind }: Notice) => kind === "devices_elsewhere")).toEqual([]);
    // The next look, a few seconds later, and not only a minute later.
    here = [{ ...AT_HOME, address: LATER }]; await door().watch();
    expect((await send({ ...phone, at: [`${LATER}:${port}`] }, "GET", "/v1/device")).status).toBe(200);
  });

  it("lets nobody in after a sleep until it knows where it is", async () => {
    await open(); const phone = await pair();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    let known!: () => void; door().look = () => new Promise((resolve) => { known = () => resolve(here); });
    vi.setSystemTime(Date.now() + 60 * 60_000);
    here = [CAFE];
    // The first one that knocks makes it look, before any timer has.
    await expect(send(phone, "GET", "/v1/device")).rejects.toThrow();
    await refused();
    known(); await door().watch(); await refused();
    expect((await ok("GET", "devices")).door.home.open).toBe(false);
    here = [AT_HOME]; const again = door().watch(true); known(); await again;
    expect((await send(phone, "GET", "/v1/device")).status).toBe(200);
  });

  it("does not close when the system has forgotten the card of the router for a moment, and says when it does not know it", async () => {
    await open(); const phone = await pair(); here = [{ ...AT_HOME, card: undefined }];
    await door().watch(true); expect((await send(phone, "GET", "/v1/device")).status).toBe(200);
    await ok("DELETE", "devices/home");
    expect(await network()).toMatchObject({ sure: false }); await letIn();
    // Once the router is known, the yes is for this one only. That is so from one look to the next, and also between the question and the yes.
    here = [AT_HOME]; await door().watch(true); expect((await send(phone, "GET", "/v1/device")).status).toBe(200);
    here = [CAFE]; await door().watch(true); await refused();
    await ok("DELETE", "devices/home"); here = [{ ...CAFE, card: undefined }]; const { id } = await network(); here = [AT_HOME];
    await ok("POST", "devices/home", { network: id }); expect((await ok("GET", "devices")).door.home).toMatchObject({ open: true, networks: [{ sure: true, yes: true }] });
    here = [CAFE]; await door().watch(true); await refused();
    // A yes without the router, and then a sleep or a restart: it can be another one that is known now.
    await ok("DELETE", "devices/home"); here = [{ ...CAFE, card: undefined }]; await letIn();
    await stop(); here = [AT_HOME]; await start(); await refused();
  });

  it("stays on over a restart with the same key, and closes with a problem that is said when the key is gone", async () => {
    await open(); const phone = await pair();
    await stop(); await start();
    expect((await note(phone, "After the restart")).status).toBe(200);
    // Nothing of the key is in the database or in what was said. Nor is the network.
    const folder = path.join(workspaceDir, "credentials-devices"), [name] = await readdir(folder), secret = await readFile(path.join(folder, name!), "utf8");
    expect(secret).toContain("PRIVATE KEY");
    const files = await Promise.all((await readdir(workspaceDir)).filter((file) => file.startsWith("solum.db")).map((file) => readFile(path.join(workspaceDir, file), "latin1")));
    for (const text of [...files, said.join("\n"), JSON.stringify(await ok("GET", "devices"))]) expect(text).not.toContain(secret.split("\n")[1]);
    for (const text of files) expect(text).not.toContain(AT_HOME.card);
    await stop(); await rm(path.join(folder, name!)); await start();
    expect((await ok("GET", "devices")).door).toMatchObject({ open: true, home: { open: false, problem: { text: { key: expect.stringMatching(/^The key by which your devices know this computer is gone/) } } } }); await refused();
    await ok("DELETE", "devices/home"); await letIn();
    await expect(send(phone, "GET", "/v1/device")).rejects.toThrow(WrongComputer);
  });

  it("says when its port is taken there, and does not count as on then", async () => {
    await ok("PATCH", "devices", { enabled: true, port });
    const taken = net.createServer().listen(port, HOME); await new Promise((resolve) => taken.on("listening", resolve));
    expect((await app("POST", "devices/home", { network: (await network()).id })).data.error).toBe(`Another program uses port ${port}. Choose another one.`);
    expect((await ok("GET", "devices")).door).not.toHaveProperty("home");
    await new Promise((resolve) => taken.close(resolve));
    await letIn();
    // Another port for the door is one for this way too.
    const next = await new Promise<number>((resolve) => { const probe = net.createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address() as net.AddressInfo; probe.close(() => resolve(port)); }); });
    expect((await ok("PATCH", "devices", { port: next })).door.home.at).toEqual([`${HOME}:${next}`]); await refused();
  });

  it("refuses browsers, names that lead here, and whoever is not in this network", async () => {
    await open(); const phone = await pair();
    // A page whose name was made to lead here (DNS rebinding) has its own name as the address.
    for (const headers of [{ Host: "evil.example" }, { Host: `evil.example:${port}` }, { Host: HOME }, { Host: `127.0.0.1:${port}` }, { Host: "localhost" }, { Origin: `https://${HOME}:${port}` }, { "Sec-Fetch-Site": "none" }]) {
      const answer = await send(phone, "GET", "/v1/device", { headers });
      expect([answer.status, Object.keys(answer.headers).filter((name) => /access-control|cookie/.test(name))], JSON.stringify(headers)).toEqual([403, []]);
    }
    // As from another part of a large network, or through a port that the router leads here from outside with the sender as it was.
    await expect(send(phone, "GET", "/v1/device", { from: "127.0.1.9" })).rejects.toThrow();
    // Some routers put their own address there. Then it can knock like everybody in this network, and has to show a token like them.
    expect((await send({ ...phone, token: undefined }, "GET", "/v1/device", { from: AT_HOME.router })).status).toBe(401);
    expect((await send(phone, "GET", "/v1/device", { from: "127.0.0.9" })).status).toBe(200);
  });

  it("slows down who guesses by the address, and neither others nor the right code nor the other way in", async () => {
    await open(); const phone = await pair(), { secret, ...code } = await readCode(), seen: number[] = [];
    for (let i = 0; i < INBOX_SERVER_LIMITS.wrong + 3; i++) seen.push((await send(i % 2 ? { ...phone, token: `solum_device_${"x".repeat(43)}` } : phone, ...(i % 2 ? ["GET", "/v1/device", { from: "127.0.0.66" }] : ["POST", "/v1/pair", { from: "127.0.0.66", body: { secret: "x", name: "x", may: ["note"] } }]) as [string, string, object])).status);
    expect([seen.slice(0, INBOX_SERVER_LIMITS.wrong).every((status) => status === 401), seen.slice(INBOX_SERVER_LIMITS.wrong)]).toEqual([true, [429, 429, 429]]);
    expect((await send({ ...code, token: "solum_device_" + "y".repeat(43) }, "GET", "/v1/device", { from: "127.0.0.67" })).status).toBe(401);
    expect((await send(phone, "GET", "/v1/device", { from: "127.0.0.66" })).status).toBe(200);
    expect((await send(code, "POST", "/v1/pair", { from: "127.0.0.66", body: { secret, name: "Phone", may: ["note"] } })).status).toBe(200);
    expect((ctx.deviceServer as any).strangers.count).toBe(0);
    // Too many connections of one address in a minute, before any TLS.
    let closed = 0; for (let i = 0; i < HOME_LIMITS.opens + 5; i++) await new Promise<void>((resolve) => { const socket = net.connect({ port, host: HOME, localAddress: "127.0.0.68" }, () => setTimeout(() => { if (socket.destroyed || socket.readableEnded) closed++; socket.destroy(); resolve(); }, i < HOME_LIMITS.opens ? 0 : 50)).on("error", () => {}).resume(); });
    expect(closed).toBeGreaterThanOrEqual(5);
    expect((await send(phone, "GET", "/v1/device")).status).toBe(200);
  });

  it("keeps a place for a paired phone, however many hold the line, and takes none from the other way in", async () => {
    await open(); const phone = await pair(), mine = await slow(phone, "Still here"), held: net.Socket[] = [];
    await vi.waitFor(() => expect(wires()).toEqual([phone.id]));
    const hold = (from: string) => new Promise<void>((resolve) => { const socket = net.connect({ port, host: HOME, localAddress: from }, () => resolve()).on("error", () => {}).resume(); held.push(socket); });
    try {
      for (let i = 0; i < HOME_LIMITS.each + 10; i++) await hold("127.0.0.50");
      await vi.waitFor(() => expect((door() as any).wires.size).toBe(HOME_LIMITS.each + 1));
      for (let one = 51; one < 57; one++) for (let i = 0; i < HOME_LIMITS.each; i++) await hold(`127.0.0.${one}`);
      await vi.waitFor(() => expect((door() as any).wires.size).toBe(HOME_LIMITS.connections));
      expect((ctx.deviceServer as any).connections.size).toBe(0);
      expect((await send(phone, "GET", "/v1/device")).status).toBe(200);
      mine.finish(); await vi.waitFor(() => expect(mine.heard.text).toContain("200 OK"));
      // Who says nothing is cut off after a few seconds, without having shown a token.
      await vi.waitFor(() => expect((door() as any).wires.size).toBe(0), { timeout: HOME_LIMITS.handshakeMs + 3_000, interval: 200 });
    } finally { for (const socket of held) socket.destroy(); }
  }, 20_000);

  it("holds its limits also when many come in one turn, before the end of any was told", async () => {
    await open(); const phone = await pair(), mine = await slow(phone, "Still here"), { wires: all } = door() as any, most = new Map<string, number>(), ends: net.Socket[] = [], held: net.Socket[] = [];
    await vi.waitFor(() => expect(wires()).toEqual([phone.id]));
    // What the system hands over in one turn cannot be steered from outside, so these are taken by hand, as real sockets of another server.
    const waiting = net.createServer(), taken: net.Socket[] = [], from = (one: number) => `127.0.0.${70 + one}`, count = (address?: string) => [...all.values()].filter((wire: any) => !address || wire.from === address).length;
    waiting.on("connection", (socket) => { taken.push(socket.on("error", () => {})); });
    await new Promise<void>((resolve) => waiting.listen(0, HOME, resolve));
    const bring = async (one: number, many: number) => { for (let i = 0; i < many; i++) await new Promise<void>((resolve) => { held.push(net.connect({ port: (waiting.address() as net.AddressInfo).port, host: HOME, localAddress: from(one) }, resolve).on("error", () => {}).resume()); }); };
    const take = () => { for (const socket of taken.splice(0)) { ends.push(socket); (door() as any).take(socket, AT_HOME.subnet); const { remoteAddress: address = "" } = socket; most.set(address, Math.max(most.get(address) ?? 0, count(address))); most.set("all", Math.max(most.get("all") ?? 0, count())); } };
    try {
      await bring(0, HOME_LIMITS.each * 3); await vi.waitFor(() => expect(taken).toHaveLength(HOME_LIMITS.each * 3));
      take();
      expect([most.get(from(0)), count()]).toEqual([HOME_LIMITS.each, HOME_LIMITS.each + 1]);
      // Each one that is not on the list any more is really closed, and the newest are the ones that stay.
      expect(ends.map(({ destroyed }) => destroyed)).toEqual(ends.map((_, i) => i < HOME_LIMITS.each * 2));
      for (let one = 1; one < 9; one++) await bring(one, HOME_LIMITS.each);
      await vi.waitFor(() => expect(taken).toHaveLength(HOME_LIMITS.each * 8));
      take();
      expect([most.get("all"), count(), ends.filter(({ destroyed }) => !destroyed).length]).toEqual([HOME_LIMITS.connections, HOME_LIMITS.connections, HOME_LIMITS.connections - 1]);
      // The ends that are told now take nobody else off the list, and the phone has kept its place.
      await vi.waitFor(() => expect(ends.filter(({ closed }) => closed)).toHaveLength(HOME_LIMITS.each * 11 - HOME_LIMITS.connections + 1));
      expect(count()).toBe(HOME_LIMITS.connections);
      mine.finish(); await vi.waitFor(() => expect(mine.heard.text).toContain("200 OK"));
    } finally { for (const socket of [...held, ...ends]) socket.destroy(); await new Promise((resolve) => waiting.close(resolve)); }
  }, 20_000);

  it("is on the list of what is allowed, and is taken back there without the other way in", async () => {
    const list = async () => ((await ok("GET", "permissions")) as PermissionList).permissions.filter(({ kind }) => kind.startsWith("device"));
    await open(); const { id } = await pair(), item = (await list()).find(({ kind }) => kind === "devices-home")!;
    expect(item).toMatchObject({ id: "devices-home", level: "on", place: `${HOME}:${port}` });
    expect(await ok("POST", "permissions/revoke", { items: [{ id: item.id, revision: item.revision }] })).toMatchObject({ failed: [] });
    await refused(); expect((await list()).map(({ id }) => id)).toEqual(["devices", `device:${id}`]);
    const { entries } = await ok("GET", "permissions/log");
    expect(entries.filter(({ subject }: any) => subject === "devices-home").map(({ event }: any) => event)).toEqual(["revoked", "granted"]);
  });

  it("is off again after a restore, and knows no phone of before", async () => {
    const folder = path.join(workspaceDir, "../backups"); await mkdir(folder);
    await open(); const phone = await pair();
    await ok("PATCH", "settings", { advanced: { backupDir: folder } });
    const { backup } = await ok("POST", "backups");
    expect((await readdir(path.join(folder, backup.name))).join()).not.toContain("credentials");
    await ok("POST", "backups/restore", { workspace: ctx.workspaceDir, folder, name: backup.name, digest: backup.digest, confirm: true });
    await stop(); await start(true);
    expect((await ok("GET", "devices")).door).toMatchObject({ enabled: false, open: false }); await refused();
    expect(ctx.devices.home()).toBeUndefined();
    await open(); await expect(send(phone, "GET", "/v1/device")).rejects.toThrow(WrongComputer);
  });
});
