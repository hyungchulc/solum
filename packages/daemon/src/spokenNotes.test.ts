import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { beginIncognito, endIncognito, putSettings, wavHeader } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

const NAME = "my-mac.tail1234.ts.net", ADDRESS = `https://${NAME}:9443`;
let workspaceDir: string, ctx: SolumContext, server: http.Server, port: number, said: string[];
const freePort = () => new Promise<number>((resolve) => { const probe = net.createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address() as net.AddressInfo; probe.close(() => resolve(port)); }); });

async function start(finishRestore = false) {
  ctx = await createSolumContext({ workspaceDir, port: 0, finishRestore });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  await ctx.deviceServer.start();
}
async function stop() {
  await ctx.deviceServer.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
}
beforeEach(async () => {
  said = [];
  for (const name of ["log", "warn", "error"] as const) vi.spyOn(console, name).mockImplementation((...all) => { said.push(all.join(" ")); });
  workspaceDir = path.join(await mkdtemp(path.join(os.tmpdir(), "solum-spoken-notes-")), "workspace");
  await mkdir(workspaceDir);
  port = await freePort();
  await start();
});
afterEach(async () => {
  vi.useRealTimers(); vi.restoreAllMocks();
  await stop();
  await rm(path.dirname(workspaceDir), { recursive: true, force: true });
});

/** The app. */
async function app(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api/${route}`, { method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1" }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: response.status, data: await response.json() as any };
}
const ok = async (...args: Parameters<typeof app>) => { const { status, data } = await app(...args); expect(status, JSON.stringify(data)).toBe(200); return data; };
/** Anybody at the port, through the user's private address. */
function device(method: string, route: string, { token, body, headers = {} }: { token?: string; body?: unknown; headers?: http.OutgoingHttpHeaders } = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; data: any }>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: route, agent: false, headers: { Host: `${NAME}:9443`, ...(token && { Authorization: `Bearer ${token}` }), ...headers } }, (res) => {
      let raw = ""; res.setEncoding("utf8").on("data", (chunk) => { raw += chunk; }).on("end", () => resolve({ status: res.statusCode!, headers: res.headers, data: raw ? JSON.parse(raw) : undefined }));
    });
    req.on("error", reject);
    req.end(body === undefined ? undefined : typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  });
}
const open = () => ok("PATCH", "devices", { enabled: true, port, address: `${ADDRESS}/` });
/** What a device reads from the code: where to go, and what to show there. */
const newCode = async () => { const url = new URL((await ok("POST", "devices/code")).code); expect(url.searchParams.get("address")).toBe(ADDRESS); return url.searchParams.get("secret")!; };
const ask = (secret: string, more: object = {}) => device("POST", "/v1/pair", { body: { secret, name: "Phone", may: ["files"], ...more } });
async function pair(more: object = {}): Promise<{ id: string; token: string }> {
  const { data } = await ask(await newCode(), more);
  await ok("POST", `devices/waiting/${data.id}`);
  return data;
}

/** From real encoders, with words of a program in them. */
const M4A = Buffer.from("AAAAHGZ0eXBNNEEgAAACAE00QSBpc29taXNvMgAAAAhmcmVlAAACPW1kYXTeAgBMYXZjNjAuMzEuMTAyAAJEoVpg6RVK7r7PrTiiZKkuVKQkg0dmHMWYbaxXEsV0lo3SXFuYti6O3DFoxmKeZ6pnKWcVKaeE4h/D1HC237/U0Bf3B3Wtys3Ktarc7ra67a21TOmzprU1qa0y0yUyUyUSUS0SUDAwMDAwMDAwMDAwMDAwMiBgYGBgYGBgZEbNmzYMiRSyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy8AEEltoZc2XLIsJtQkwm4nD/+5/3+taua1XP//L/1/Eatw5//q/+36mpd33//y/8/3NScWEvG7TML0vPPPBLyQwSL0VYXLNg8fOxeR5e89pbj3387d1M70870873NO9OpTyZznU89zVUqwl7s/eo59+ez99CEICBhEKS6kWMGUjRSpI6pBgm6SCboME3QYJCcgay7dtEjq4SV1+NVfoaR9uBzuEZpTAwMDEhzINmodnwAQSXshpzbLm5TaXkr/+3/5a641c1M//5f+d8cauan/+nX/loB/t//c/HQS4KWxo5TWS7aO27tpbBzRZwWjZwqbOHAY4EgwScNhJVZvNpwmmbZCQkJmc27nKeXZP67i77Ls35YIeD8B/0iepI7Vq/jRFFRFx3RcaIvl9IootbcQii1riinQDGD8KijUb5JxgeieyYf3+2XCDraT629V+ZZHKU5qUGSy3KCfGCJWXX8VryQnt0vS1+F4LhRXCig0VDwAEYgbRwAAADam1vb3YAAABsbXZoZAAAAAAAAAAAAAAAAAAAA+gAAACWAAEAAAEAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIAAAI1dHJhawAAAFx0a2hkAAAAAwAAAAAAAAAAAAAAAQAAAAAAAACWAAAAAAAAAAAAAAABAQAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAJGVkdHMAAAAcZWxzdAAAAAAAAAABAAAAlgAABAAAAQAAAAABrW1kaWEAAAAgbWRoZAAAAAAAAAAAAAAAAAAAPoAAAA1gVcQAAAAAAC1oZGxyAAAAAAAAAABzb3VuAAAAAAAAAAAAAAAAU291bmRIYW5kbGVyAAAAAVhtaW5mAAAAEHNtaGQAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAARxzdGJsAAAAanN0c2QAAAAAAAAAAQAAAFptcDRhAAAAAAAAAAEAAAAAAAAAAAABABAAAAAAPoAAAAAAADZlc2RzAAAAAAOAgIAlAAEABICAgBdAFQAAAAAAUoEAAFKBBYCAgAUUCFblAAaAgIABAgAAACBzdHRzAAAAAAAAAAIAAAADAAAEAAAAAAEAAAFgAAAAHHN0c2MAAAAAAAAAAQAAAAEAAAAEAAAAAQAAACRzdHN6AAAAAAAAAAAAAAAEAAAAvwAAALAAAADBAAAABQAAABRzdGNvAAAAAAAAAAEAAAAsAAAAGnNncGQBAAAAcm9sbAAAAAIAAAAB//8AAAAcc2JncAAAAAByb2xsAAAAAQAAAAQAAAABAAAAwXVkdGEAAACWbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAABpaWxzdAAAAB6pbmFtAAAAFmRhdGEAAAABAAAAAFNFQ1JFVAAAACWpdG9vAAAAHWRhdGEAAAABAAAAAExhdmY2MC4xNi4xMDEAAAAeqWNtdAAAABZkYXRhAAAAAQAAAABTRUNSRVQAAAAjbG9jaQAAAAAVxwAAABIPXAA7VHoAAAAAZWFydGgAAA==", "base64");
const WEBM = Buffer.from("GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQRChYECGFOAZwH/////////EU2bdKtNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggFA7AEAAAAAAABoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkB7qYZTRUNSRVRNgI1MYXZmNjAuMTYuMTAxV0GNTGF2ZjYwLjE2LjEwMRZUrmvlrgEAAAAAAABc14EBc8WI7QxMhfF8HxucgQAitZyDdW5kiIEAhoZBX09QVVNWqoNjLqBWu4QExLQAg4EC4ZGfgQG1iEDncAAAAAAAYmSBEGOik09wdXNIZWFkAQE4AYC7AAAAAAASVMNn2XNzoGPAgGfImkWjh0VOQ09ERVJEh41MYXZmNjAuMTYuMTAxc3OzY8CLY8WI7QxMhfF8HxtnyKJFo4dFTkNPREVSRIeVTGF2YzYwLjMxLjEwMiBsaWJvcHVzH0O2dUDP54EAo5uBAACACILiNEVFWJq34IlDZEoIMOMjIBAJTs6jmYEAFYAIo0EefsD3p/PgTTuhK/Wbka83dx6jlIEAKYAInV+wdzKqZvaDmzpUqO8go5eBAD2ACJ1fsHcvR4kfmKP5RdKI+QK3sKOUgQBRgAidX7B3MqpeUrp8zjQC9VCjloEAZYAInXOgPermmYz1EP4jKeahwGCjlYEAeYAInV+wdzKqW/C8Dx2D8p9HgKCeoZaBAI0ACJ2uoJgtUtNN7dpIBSpiIxT2daKDNWfg", "base64");
const FILM = Buffer.from("GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQRChYECGFOAZwEAAAAAAAg0EU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHYTbuMU6uEElTDZ1OsggGETbuMU6uEHFO7a1Osgggd7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsirXsYMPQkBNgI1MYXZmNjAuMTYuMTAxV0GNTGF2ZjYwLjE2LjEwMUSJiEBeAAAAAAAAFlSua0CmrgEAAAAAAAA414EBc8WIcRbo137e23+cgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QCYloA4ImwgRC6gRCagQKuAQAAAAAAAFzXgQJzxYgPmPx0Y4NdTZyBACK1nIN1bmSIgQCGhkFfT1BVU1aqg2MuoFa7hATEtACDgQLhkZ+BAbWIQOdwAAAAAABiZIEQY6KTT3B1c0hlYWQBATgBgLsAAAAAABJUw2dA1nNzoGPAgGfImkWjh0VOQ09ERVJEh41MYXZmNjAuMTYuMTAxc3PWY8CLY8WIcRbo137e239nyKFFo4dFTkNPREVSRIeUTGF2YzYwLjMxLjEwMiBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAwLjEyMDAwMDAwMABzc9djwItjxYgPmPx0Y4NdTWfIokWjh0VOQ09ERVJEh5VMYXZjNjAuMzEuMTAyIGxpYm9wdXNnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAwLjEwODAwMDAwMAAfQ7Z1RbfngQCjQTCCAACA+LSvyqrltbCmHLF66f460AaFUUzpKQHPl3T0gE1bC0oT5g/1f/GA1rDBNqgrJf1mNfZF4wlkEi3dPmbYu+GHR9DlhCp9NxQNVe/GTVaqN9wnuXUN1OtI5qI7zztftxwpF/+Cts1f9202dCGx1EbKQad2A9A6ox+j8Ub8HEXQUEnisuXVMnG8diOE9wHIwvSflY0+X/lAaT9Ms1oZeI7wHrYFeJuJltcP2bPa1KID9luV7ffnQ8iHPowBKyiHPpSzLwLmCjeqRKFDde70ynIzMjqVDGYFcyK7zN1KJ4svR0/aiZhRNxBIPstf9F5xR1utZ7AM2U1Wox8IxK6fkF55Y7eX3c1Yf8SZQ9LFDi58N8034JRbIFvNtz8VSJtWhFB5zyc4StHTMKAS2wNto72BAACA8AIAnQEqEAAQAABHCIWFiIWEiAICAnWqA/gD+gINTRgA/v1u8//jmTcwxP+Obf/xYTwOKMj/8VEAo0CoggAVgPixcppqM31vndht1/vF89kx6yno5tSlXM/zucknpTLYtc4+pgrXboz7vX+bgZgzq8zvqHzLO1ODR5p+tAVMP2CoAHyxrZoAmWUHNeFMWNBrxz5o3z29/9s4ychlpmVbb039XYqN7lGNC2yfv92sP9ylFX0g1Dfaxa6TVpiJ1r3u6eL041nzIgpS+WpaR9zkgkc/wdLmOCvJBO9fuP2XDZmpCh2uo0CyggApgPiwTc8qEiL2vqwgGWymhGo3exoNPnLaVz4wMZH6xDgxMTiW2hXFTK9Yp0W3QC02ruz/PPPSyrbM2z2IXTQlg2HFwVcx+TSFH78wtMfK+VOJmcYRn/Wyn+uIhZpqo4M22W48QmawU5u2TXAMMoNTxI+Ctlk8KvYVhJ/0SYNlJ+A3PPUKyGFg7MtPJkbQyeSCQJcIVLccHkC1VfKHsHBnBJBcbjij9uP7mO0XRBzPrqOVgQAoALEBAAUQrAAYABhYL/QACAAAo0CuggA9gPitbcGiLsQfPYSWxYOynMA+Lczjfpl45KZXH3TzSr/TSRsP951P8wM2ZQ1Bh0BWH523KLwRzOM5IFi6PLQX8XyLZ/T/uU9kjkiNAFOLgvuWkRkUHUPY63fI2q55hZ/zRnNpts2Dx9bgA7JOQsvcr0qB+LwF8mtuELtlPYxt8PrGUSG8WS9/wejSY2dGFOoS+iRnV5GScyv71Tn2bv7cz0/7YCxTLhBT8C2uo0CxggBRgPiv6nRPja3iMtLzY20uze5to8RuTOkncslk1jyKN2wedln473xttq+ooPedcIL/Ua3XSCdZOqK2s5j6pWfVdA8Be63xnsK3ACYEyX25YvZz6xc0VDTNx+IXxxZF465y/TiDhs/NRV3lFbFryllVWgYUJdnrf1sNqQR+eVi0C5u5DqC5QR0dR2IZqy8fE8bv+/7aVWfdrDE1hN8tNB6MvrvrrkftqlhZUInsvteuo5WBAFAAsQEABRCsABgAGFgv9AAIAACgQUyhQUKCAGUA+LU3muTV1NVxA29u6sx0J5V2K+z9uJCRFGL/m09jvJDk6q4YO8pRHmpXXcX00CWcDg+L6KKDvkU0RpsCNnVb5kKyuMjOo3Vebm3BRgLsgytM+haEOH/YtpteG87LoHTCIvbdeegCfF5bhqmMF4eCT5/+J16dBA8+sbG9YwAHz8uGxTUcOqlUc2N1V2PvfiLMbirApG+Y9enU7MAAAAAAAAAAAAAAAAAAAAAJ3ZSYKBR4vWo1WrqZ8IWK1uUTkozALTVbcV+gfstuSPw9rVHkRt1CTZDGAEhXYyz9kDPiAfvm3URh30DlLQshOkatYRZs0X5aZRhScE9FwEkJBMY2ZTenK3jvbGwgKLvmuii505n+uesPDNv6xZ8E0mE1o8XD2U6DHKPfPvJzuXb0X9QZHh/GVMGSXWKiCDdnjpCtdaKEAM3+YBxTu2uSu5CzgQC3i/eBAfGCAmDwggE2", "base64");

async function send(token: string, bytes: Buffer, more: object = {}) {
  const begun = await device("POST", "/v1/files", { token, body: { key: crypto.randomUUID(), name: "memo.m4a", size: bytes.length, spoken: true, ...more } });
  if (begun.status !== 200) return begun;
  const part = await device("PUT", `/v1/files/${begun.data.id}?at=0`, { token, body: bytes });
  return part.status !== 200 ? part : device("POST", `/v1/files/${begun.data.id}/done`, { token, body: { size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") } });
}
const LINE = (name = "memo.m4a") => `(There is no text of “${name}” yet.)`;
const noteOf = ({ data }: { data: any }) => ctx.db.getRecord(data.saved)!;
/** A Mac with the helper: what it hears, piece by piece. */
function mac(answers: (string | { reason: string })[], seconds = 1) {
  const pieces: number[] = [], speech = { writes: true, languages: vi.fn(async (): Promise<string[] | string> => ["en-US"]), hear: vi.fn(async (sound: Buffer) => { pieces.push(sound.length - 44); const one = answers.shift() ?? { reason: "recognitionFailed" }; return typeof one === "string" ? { lines: [one], gaps: 0 } : one; }) };
  ctx.nativeSpeech = speech as any;
  const { spokenNotes } = ctx; spokenNotes!.times = { waitMs: 1_000, lookMs: 5 };
  // As macOS writes it, with something before the samples.
  const toWav = vi.fn(async (_from: string, to: string) => { const samples = Buffer.alloc(seconds * 32_000), head = wavHeader(samples.length); await writeFile(to, Buffer.concat([head.subarray(0, 36), Buffer.from("FLLR\x04\0\0\0abcd", "latin1"), head.subarray(36), samples])); return true; });
  spokenNotes!.toWav = toWav;
  return { speech, toWav, pieces };
}

describe("a note that was spoken into a phone", () => {
  it("is kept with its sound where nobody can write its text, and says so, once", async () => {
    await open(); putSettings(ctx.db, { general: { language: "en" } });
    const { token } = await pair(), key = crypto.randomUUID(), sent = await send(token, M4A, { key }); await ctx.spokenNotes!.done;
    expect(sent).toMatchObject({ status: 200, data: { state: "saved" } }); expect((await send(token, M4A, { key })).data).toEqual(sent.data);
    expect(noteOf(sent)).toMatchObject({ type: "note", title: "memo.m4a", body: LINE(), provenance: "user_direct", properties: { device: "Phone" } });
    const [file] = noteOf(sent).attachments, kept = await readFile(path.join(workspaceDir, file!.relativePath));
    expect([file!.mimeType, file!.name, kept.length, kept.includes("SECRET"), M4A.includes("SECRET")]).toEqual(["audio/mp4", "memo.m4a", M4A.length, false, true]);
    expect(ctx.db.listRecords({ type: "note" }).filter(({ properties }) => properties.device)).toHaveLength(1);
    // What was written with it stays above the line.
    expect(noteOf(await send(token, WEBM, { name: "a.webm", text: "For the garden\nRoses #home" }))).toMatchObject({ title: "For the garden", body: `Roses\n\n${LINE("a.webm")}`, tags: ["home"], attachments: [{ mimeType: "audio/webm" }] });
    // A Mac that may not recognize speech is the same.
    const { speech, toWav } = mac([]); speech.languages.mockResolvedValue("authorizationDenied");
    const denied = await send(token, M4A); await ctx.spokenNotes!.done;
    expect([noteOf(denied).body, toWav.mock.calls.length]).toEqual([LINE(), 0]);
  });

  it("gets its text on the computer that can write it, in place of the line, and leaves no copy", async () => {
    await open(); putSettings(ctx.db, { general: { language: "en" } });
    const { token } = await pair(), { toWav, speech } = mac(["Buy roses. And a spade."]);
    const sent = await send(token, M4A); await ctx.spokenNotes!.done;
    expect(noteOf(sent)).toMatchObject({ title: "Buy roses.", body: "Buy roses. And a spade.", attachments: [{ mimeType: "audio/mp4" }] });
    expect([toWav.mock.calls[0]![0], speech.hear.mock.calls[0]!.slice(1, 2), await readdir(path.join(workspaceDir, "incoming"))]).toEqual([path.join(workspaceDir, noteOf(sent).attachments[0]!.relativePath), ["auto"], []]);
    // Words that were written with it keep the title.
    mac(["Roses."]); const both = await send(token, M4A, { text: "Garden" }); await ctx.spokenNotes!.done;
    expect(noteOf(both)).toMatchObject({ title: "Garden", body: "Roses." });
  });

  it("is heard in pieces, waits while a recording is written down, and says where a part is missing", async () => {
    await open(); putSettings(ctx.db, { general: { language: "en" } });
    const { token } = await pair(), { pieces } = mac([{ reason: "busy" }, "One.", { reason: "timedOut" }, { reason: "emptyTranscript" }, "Four.", "Five.", "Six."], 150);
    const sent = await send(token, M4A); await ctx.spokenNotes!.done;
    expect(noteOf(sent).body).toMatch(/^One\. \(This part could not be transcribed\.\) Four\./);
    expect(pieces.slice(1).reduce((sum, one) => sum + one, 0)).toBe(150 * 32_000); expect(Math.max(...pieces)).toBeLessThanOrEqual(60 * 32_000);
    // Too much that fails, or something that holds for all of it, is no text.
    for (const answers of [Array(9).fill({ reason: "recognitionFailed" }), ["One.", { reason: "authorizationDenied" }]]) { mac(answers, 150); const bad = await send(token, M4A); await ctx.spokenNotes!.done; expect(noteOf(bad).body).toBe(LINE()); }
  });

  it("puts nothing over what the person has written meanwhile, and nothing into a note that is gone or while Solum is incognito", async () => {
    await open(); putSettings(ctx.db, { general: { language: "en" } });
    const { token } = await pair();
    const during = async (what: (id: string) => void) => { const { speech } = mac([]); let id = ""; speech.hear.mockImplementation(async () => { what(id); return { lines: ["Heard."], gaps: 0 }; });
      const wait = speech.languages; let go!: () => void; const ready = new Promise<void>((resolve) => { go = resolve; }); wait.mockImplementation(async () => { await ready; return ["en-US"]; });
      const sent = await send(token, M4A); id = sent.data.saved; go(); await ctx.spokenNotes!.done; return ctx.db.getRecord(id); };
    expect(await during((id) => ctx.db.updateRecord(id, { title: "Mine", body: `Above\n${LINE()}\nbelow` }))).toMatchObject({ title: "Mine", body: "Above\nHeard.\nbelow" });
    expect(await during((id) => ctx.db.updateRecord(id, { body: "I wrote it myself" }))).toMatchObject({ body: "I wrote it myself" });
    expect(await during((id) => ctx.db.deleteRecord(id))).toBeNull();
    expect(await during(() => beginIncognito(ctx.db, true))).toMatchObject({ body: LINE() });
    endIncognito(ctx.db);
  });

  it("is a sound and no film, and needs the right for files", async () => {
    await open();
    const { token } = await pair(), without = await pair({ name: "Watch", may: ["note"] });
    expect((await send(without.token, M4A)).status).toBe(403);
    expect(await send(token, FILM, { name: "film.webm" })).toMatchObject({ status: 415, data: { why: "place" } });
    expect((await send(token, M4A, { keepPlace: true })).status).toBe(400);
    // The same without a word that it was spoken: a file, and nobody listens to it. A WebM can be a film then, so it is refused.
    const { toWav } = mac(["Heard."]), file = await send(token, M4A, { spoken: false }); await ctx.spokenNotes!.done;
    expect([noteOf(file).body, noteOf(file).attachments[0]!.mimeType, toWav.mock.calls.length]).toEqual(["", "audio/mp4", 0]);
    expect((await send(token, WEBM, { spoken: false })).data.why).toBe("place");
    // Something else that says it was spoken is only a file.
    const words = await send(token, Buffer.from("not a sound"), { name: "x.txt" }); expect([noteOf(words).body, noteOf(words).attachments[0]!.mimeType]).toEqual(["", "text/plain"]);
    for (const [bytes, type] of [["#!AMR\n", "audio/amr"], ["\xff\xf1\x50\x80", "audio/aac"], ["caff\0\x01\0\0", "audio/x-caf"], ["RIFF\0\0\0\0WAVEfmt ", "audio/wav"], ["OggS\0", "audio/ogg"]] as const) expect(noteOf(await send(token, Buffer.from(bytes, "latin1"), { name: "a" })).attachments[0]!.mimeType).toBe(type);
    await ctx.spokenNotes!.done;
  });
});
