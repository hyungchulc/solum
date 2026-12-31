import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { generateKeyPairSync } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sha256Hex, type UpdateFile } from "./updateCheck.js";
import { downloadUpdate, fetchUpdateFeed, isUpdateFile, type UpdateFetch } from "./updateFetch.js";
import { feedAddress, placeOfUpdates, UPDATE_SOURCE } from "./updateSource.js";

const HOME = "https://updates.example", place = new URL(`${HOME}/solum/`);
const bytes = Buffer.from("the new app ".repeat(5000));
const file = (more: Partial<UpdateFile> = {}): UpdateFile => ({ platform: "darwin-arm64", url: `${HOME}/solum/1.4.0.zip`, sha256: sha256Hex(bytes), size: bytes.byteLength, ...more });

let dir: string, server: http.Server, answer: http.RequestListener, asked: http.IncomingMessage[], hosts: string[];
/** The addresses are https ones, and a server on this computer stands behind them. */
const fetcher: UpdateFetch = (url, init) => {
  const { host, pathname } = new URL(url);
  hosts.push(host);
  return fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${pathname}`, init);
};
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "solum-updates-"));
  [asked, hosts] = [[], []];
  answer = (_, res) => res.end(bytes);
  server = http.createServer((req, res) => { asked.push(req); answer(req, res); });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  await rm(dir, { recursive: true, force: true });
});
const get = (what = file(), more: Parameters<typeof downloadUpdate>[3] = {}) => downloadUpdate(what, place, join(dir, "new.zip"), { fetcher, ...more });

describe("the place for updates", () => {
  const publicKey = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString();

  it("is empty in the source, or whole: half of it would be a build that looks as if it had updates", () => {
    if (UPDATE_SOURCE.address || UPDATE_SOURCE.publicKey) expect(placeOfUpdates(UPDATE_SOURCE)).toBeInstanceOf(URL);
    else expect(placeOfUpdates(UPDATE_SOURCE)).toBeUndefined();
  });

  it("is a folder at an https address, with a key of the right kind", () => {
    expect(feedAddress(placeOfUpdates({ address: place.href, publicKey })!, "beta").href).toBe(`${HOME}/solum/beta.json`);
    for (const address of ["", "http://updates.example/solum/", `${HOME}/solum`, `${HOME}/solum/?a=1`, "https://a:b@updates.example/", "file:///solum/"]) expect(placeOfUpdates({ address, publicKey })).toBeUndefined();
    expect(placeOfUpdates({ address: place.href, publicKey: "" })).toBeUndefined();
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ type: "spki", format: "pem" }).toString();
    expect(placeOfUpdates({ address: place.href, publicKey: rsa })).toBeUndefined();
  });
});

describe("the feed", () => {
  const feed = feedAddress(place, "stable"), look = (more = {}) => fetchUpdateFeed(feed, { fetcher, ...more });

  it("is asked for in the same words by everybody", async () => {
    answer = (_, res) => res.end("{}");
    expect(await look()).toBe("{}");
    const [{ method, url, headers }] = asked as [http.IncomingMessage];
    expect([method, url]).toEqual(["GET", "/solum/stable.json"]);
    const { host, connection, pragma, "cache-control": cache, "sec-fetch-mode": mode, ...rest } = headers;
    expect(rest).toEqual({ "user-agent": "Solum", accept: "*/*", "accept-language": "*", "accept-encoding": "identity" });
  });

  it("follows no redirect, takes nothing but a 200, and no endless answer", async () => {
    answer = (_, res) => res.writeHead(302, { Location: `${HOME}/solum/other.json` }).end();
    await expect(look()).rejects.toThrow("did not answer as expected");
    expect(asked).toHaveLength(1);
    answer = (_, res) => res.writeHead(404).end("no");
    await expect(look()).rejects.toThrow("did not answer as expected");
    answer = (_, res) => { const more = () => { while (!res.destroyed && res.write("x".repeat(65_536))); }; res.on("drain", more); more(); };
    await expect(look()).rejects.toThrow("did not answer as expected");
  });

  it("says so when nobody is there, or nobody answers, and ends with whoever wanted it", async () => {
    await expect(fetchUpdateFeed(feed, { fetcher: () => Promise.reject(new TypeError("fetch failed")) })).rejects.toThrow("could not reach the place for updates");
    answer = () => {};
    await expect(look({ ms: 50 })).rejects.toThrow("could not reach the place for updates");
    const stop = new AbortController(), wait = look({ signal: stop.signal });
    stop.abort(new Error("enough"));
    await expect(wait).rejects.toThrow("enough");
  });
});

describe("the file of an update", () => {
  it("has its name only when it is exactly the one of the release", async () => {
    const seen: number[] = [];
    await get(file(), { onBytes: (done) => seen.push(done) });
    expect(await readFile(join(dir, "new.zip"))).toEqual(bytes);
    expect(seen.at(-1)).toBe(bytes.byteLength);
    expect(await isUpdateFile(join(dir, "new.zip"), file())).toBe(true);
    expect(await isUpdateFile(join(dir, "new.zip"), file({ sha256: "0".repeat(64) }))).toBe(false);
    expect(await isUpdateFile(join(dir, "new.zip"), file({ size: 5 }))).toBe(false);
    expect(await isUpdateFile(join(dir, "none.zip"), file())).toBe(false);
  });

  it("leaves nothing when it is another one, longer, shorter or cut off", async () => {
    const other = Buffer.from(bytes);
    other[7] = 1;
    const chunked = (body: Buffer): http.RequestListener => (_, res) => { res.write(body.subarray(0, 1000)); res.end(body.subarray(1000)); };
    for (const body of [other, Buffer.concat([bytes, Buffer.from("!")]), bytes.subarray(1)]) {
      answer = chunked(body);
      await expect(get()).rejects.toThrow("is not the one that was announced");
      answer = (_, res) => res.end(body);
      await expect(get()).rejects.toThrow("is not the one that was announced");
    }
    answer = (_, res) => { res.writeHead(200, { "Content-Length": bytes.byteLength }); res.write(bytes.subarray(0, 100), () => res.destroy()); };
    await expect(get()).rejects.toThrow("could not reach the place for updates");
    expect(await readdir(dir)).toEqual([]);
  });

  it("is only taken from the host of the build, also over a redirect", async () => {
    await expect(get(file({ url: "https://other.example/1.4.0.zip" }))).rejects.toThrow("did not answer as expected");
    expect(hosts).toEqual([]);
    for (const to of ["https://other.example/x.zip", "http://updates.example/x.zip", "https://updates.example:444/x.zip"]) {
      answer = (_, res) => res.writeHead(302, { Location: to }).end();
      await expect(get()).rejects.toThrow("did not answer as expected");
    }
    expect(new Set(hosts)).toEqual(new Set(["updates.example"]));
    answer = (req, res) => req.url === "/solum/files/new.zip" ? res.end(bytes) : res.writeHead(302, { Location: "files/new.zip" }).end();
    await get();
    answer = (_, res) => res.writeHead(302, { Location: "again" }).end();
    asked = [];
    await expect(get()).rejects.toThrow("did not answer as expected");
    expect(asked).toHaveLength(4);
  });

  it("can be stopped, and gives up when nothing more comes", async () => {
    answer = (_, res) => { res.write(bytes.subarray(0, 100)); };
    const stop = new AbortController();
    const wait = get(file(), { signal: stop.signal, onBytes: () => stop.abort(new Error("stopped by the user")) });
    await expect(wait).rejects.toThrow("stopped by the user");
    await expect(get(file(), { quietMs: 60 })).rejects.toThrow("could not reach the place for updates");
    expect(await readdir(dir)).toEqual([]);
  });
});
