// The chat of the app without its screens, against the real solumd over HTTP. A stand-in plays the program of the model.
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { homeConversation } from "../../../packages/daemon/src/homeConversation";
import { HomeDesk, type Part } from "../../../packages/daemon/src/homeTurns.testProgram";
import type { Fetch } from "../src/phone/requests";
import { Handset } from "./world";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });
const NAME = "my-mac.tail1234.ts.net", ADDRESS = `https://${NAME}:9443`, SLOW: Part = { when: "heron", say: ["Herons ", "are grey."], holdAt: 1 };
let desk: HomeDesk, handset: Handset, folder: string, port: number, way: "open" | "closed" | "lost", asked: string[], bodies: string[];

const freePort = () => new Promise<number>((resolve) => { const probe = net.createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address() as net.AddressInfo; probe.close(() => resolve(port)); }); });
const over: Fetch = (url, { method, headers, body, signal }) => new Promise((resolve, reject) => {
  const { pathname, search } = new URL(url), now = way;
  asked.push(`${method} ${pathname}`);
  if (typeof body === "string") bodies.push(body);
  if (now === "closed") { reject(new TypeError("Network request failed")); return; }
  const req = http.request({ host: "127.0.0.1", port, method, path: pathname + search, agent: false, signal, headers: { ...headers, Host: `${NAME}:9443`, ...(body !== undefined && { "Content-Length": String(Buffer.byteLength(body)) }) } }, (res) => {
    let raw = "";
    res.setEncoding("utf8").on("data", (chunk) => { raw += chunk; }).on("end", () => {
      if (now === "lost") reject(new TypeError("The network connection was lost."));
      else resolve({ status: res.statusCode!, headers: { get: (name) => res.headers[name] as string ?? null }, text: async () => raw });
    });
  });
  req.on("error", reject).end(body);
});
const app = async (method: string, route: string, body?: unknown) => { const { status, data } = await desk.send(method, `/api/${route}`, body); expect(status, JSON.stringify(data)).toBe(200); return data; };
const chat = () => handset.phone.chat, state = () => chat().state;
const sees = (what: () => void) => vi.waitFor(what, { timeout: 20_000, interval: 20 });
async function pair() {
  expect(await handset.phone.pair((await app("POST", "devices/code")).code, "Phone")).toBeNull();
  await app("POST", `devices/waiting/${handset.phone.state.asked!.id}`);
  expect(await handset.phone.asks()).toBe("allowed");
}

beforeEach(async () => {
  asked = []; bodies = []; way = "open";
  desk = new HomeDesk(); vi.stubEnv("PATH", desk.env.PATH); vi.stubEnv("OLLAMA_HOST", desk.env.OLLAMA_HOST);
  port = await freePort();
  await desk.open();
  await app("PATCH", "settings", { models: { defaultProvider: "claude", routingMode: "manual" } });
  await app("PATCH", "devices", { enabled: true, port, address: ADDRESS });
  folder = mkdtempSync(path.join(os.tmpdir(), "solum-phone-chat-"));
  handset = new Handset(path.join(folder, "phone.db"), over);
  handset.rest = () => new Promise((resolve) => setTimeout(resolve, 20));
  await handset.start();
});
afterEach(async () => { chat().close(); handset.close(); await desk.ctx?.deviceServer.close(); await desk.close(); rmSync(folder, { recursive: true, force: true }); vi.unstubAllEnvs(); });

describe("the chat on the phone", () => {
  it("says who answers, shows the answer while it is written, and has what was said on the computer", async () => {
    await pair(); desk.play([SLOW]);
    chat().open();
    await sees(() => expect(state()).toMatchObject({ known: true, who: { id: "claude", name: "Claude Code" }, turns: [], trouble: undefined }));
    expect(chat().ask("What is a heron?")).toBe(true);
    await sees(() => expect(state()).toMatchObject({ mine: [], now: { text: "What is a heron?", answer: "Herons ", state: "running" } }));
    // The question goes with the time zone of the phone, so that the computer reads "today" there (#902).
    expect(bodies.map((raw) => JSON.parse(raw))).toContainEqual(expect.objectContaining({ text: "What is a heron?", timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }));
    desk.go();
    await sees(() => expect(state()).toMatchObject({ now: undefined, turns: [{ text: "What is a heron?", answer: "Herons are grey.", from: "Phone", state: "done" }] }));
    await (await desk.ask("And a stork?")).reply;
    await sees(() => expect(state().turns.map(({ text }) => text)).toEqual(["What is a heron?", "And a stork?"]));
    // Opened anew, it is the same chat and nothing twice.
    chat().close(); chat().open();
    await sees(() => expect(state().turns).toHaveLength(2));
    expect(chat().ask("  ")).toBe(false);
  });

  it("asks once although the answer was lost and the app was closed, and what waited too long only after a yes", async () => {
    await pair();
    chat().open(); await sees(() => expect(state().known).toBe(true));
    way = "lost"; chat().ask("One"); await sees(() => expect(state().waits).toBe("unreachable"));
    await handset.start(); way = "open";
    chat().open();
    await sees(() => expect(state().turns.map(({ text }) => text)).toEqual(["One"]));
    expect(state().mine).toEqual([]);
    expect(desk.asked()).toEqual(["One"]);
    way = "closed"; chat().ask("Two");
    const now = handset.now; handset.now = () => now() + 4 * 3_600_000;
    await handset.start(); way = "open"; chat().open();
    await sees(() => expect(state()).toMatchObject({ known: true, mine: [{ text: "Two", why: "old" }] }));
    expect(desk.asked()).toEqual(["One"]);
    chat().sendAnyway(state().mine[0]!.key);
    await sees(() => expect(desk.asked()).toEqual(["One", "Two"]));
    // Taken back before it was sent, it never goes.
    way = "closed"; chat().ask("Three"); chat().drop(state().mine[0]!.key); way = "open";
    await chat().send();
    expect(desk.asked()).toEqual(["One", "Two"]);
  });

  it("asks nobody whom the person was not shown", async () => {
    await pair();
    // Written before the chat was ever seen.
    chat().ask("Early"); await chat().send();
    expect(state().mine).toMatchObject([{ text: "Early" }]);
    chat().open();
    await sees(() => expect(state().mine).toMatchObject([{ text: "Early", why: "who" }]));
    chat().sendAnyway(state().mine[0]!.key);
    await sees(() => expect(desk.asked()).toEqual(["Early"]));
    chat().close();
    // Meanwhile somebody else is chosen on the computer, and there he does not answer.
    await app("PATCH", "settings", { models: { defaultProvider: "codex" } });
    chat().ask("To whom?");
    await sees(() => expect(state()).toMatchObject({ who: { id: "codex" }, mine: [{ text: "To whom?", to: "claude", why: "who" }] }));
    expect(desk.asked()).toEqual(["Early"]);
    chat().sendAnyway(state().mine[0]!.key);
    await sees(() => expect(state()).toMatchObject({ waits: "nobody", mine: [{ text: "To whom?" }] }));
  });

  it("has an answer while something long goes on beside it, and can stop that alone", async () => {
    await pair(); desk.play([SLOW]);
    chat().open(); await sees(() => expect(state().known).toBe(true));
    chat().ask("What is a heron?"); await sees(() => expect(state().now?.answer).toBe("Herons "));
    chat().ask("And a stork?");
    await sees(() => expect(state()).toMatchObject({ now: undefined, turns: [{ text: "And a stork?", answer: "Fine." }], beside: [{ text: "What is a heron?", answer: "Herons ", state: "running" }] }));
    await chat().stop(state().beside[0]!.id);
    await sees(() => expect(state()).toMatchObject({ beside: [], turns: [{ text: "And a stork?" }, { text: "What is a heron?", answer: "Herons ", state: "stopped" }] }));
  });

  it("stops an answer, and takes back what waits on the computer", async () => {
    await pair(); desk.play([SLOW]);
    homeConversation(desk.ctx!).store.most = 1;
    chat().open(); await sees(() => expect(state().known).toBe(true));
    chat().ask("What is a heron?"); await sees(() => expect(state().now?.answer).toBe("Herons "));
    chat().ask("Never mind"); await sees(() => expect(state().next).toMatchObject([{ text: "Never mind", state: "waiting" }]));
    await chat().stop(state().next[0]!.id);
    await chat().stop(state().now!.id);
    await sees(() => expect(state()).toMatchObject({ next: [], now: { text: "What is a heron?", answer: "Herons ", state: "stopped" } }));
  });

  it("keeps nothing of what was said when the right or the device ends, and says why", async () => {
    await pair();
    chat().open(); chat().ask("Hello"); await sees(() => expect(state().known).toBe(true));
    for (const { key } of state().mine) chat().sendAnyway(key);
    await sees(() => expect(state().turns).toHaveLength(1));
    const { id } = handset.phone.state.computer!;
    await app("PATCH", `devices/${id}`, { right: "chat", allowed: false });
    await sees(() => expect(state()).toMatchObject({ trouble: "not_allowed", turns: [], known: false }));
    expect(JSON.stringify([...handset.kept])).not.toContain("Hello");
  });
});
