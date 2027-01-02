// The app without its screens, against the real solumd over HTTP. Only the way between them and the phone are made up.
import { mkdtemp, mkdir, readdir, readFile, rm } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "../../../packages/daemon/src/app";
import { daysAhead, isOfToday } from "../src/phone/due";
import { NOTE_LIMIT, type PhoneState } from "../src/phone/phone";
import { isOver, remindersOf } from "../src/phone/reminders";
import type { Fetch } from "../src/phone/requests";
import { Handset, sqlOf } from "./world";

const NAME = "my-mac.tail1234.ts.net", ADDRESS = `https://${NAME}:9443`;
let folder: string, ctx: SolumContext, server: http.Server, port: number, said: string[], handset: Handset;
/** What becomes of a request: it comes through, the phone has no way out, or the way breaks before the answer is back. */
let way: "open" | "closed" | "lost", asked: string[], queried: string[], cut: (method: string) => boolean;

const freePort = () => new Promise<number>((resolve) => { const probe = net.createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address() as net.AddressInfo; probe.close(() => resolve(port)); }); });
const over: Fetch = (url, { method, headers, body, signal }) => new Promise((resolve, reject) => {
  const { origin, pathname, search } = new URL(url), now = way;
  asked.push(`${method} ${pathname}`); queried.push(`${method} ${pathname}${search}`);
  if (origin !== ADDRESS || now === "closed" || cut(method)) { reject(new TypeError("Network request failed")); return; }
  const req = http.request({ host: "127.0.0.1", port, method, path: pathname + search, agent: false, signal, headers: { ...headers, Host: `${NAME}:9443`, ...(body !== undefined && { "Content-Length": String(Buffer.byteLength(body)) }) } }, (res) => {
    let raw = "";
    res.setEncoding("utf8").on("data", (chunk) => { raw += chunk; }).on("end", () => {
      if (now === "lost") reject(new TypeError("The network connection was lost."));
      else resolve({ status: res.statusCode!, headers: { get: (name) => res.headers[name] as string ?? null }, text: async () => raw });
    });
  });
  req.on("error", reject).end(body);
});
async function app(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api/${route}`, { method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1" }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  const data = await response.json() as any;
  expect(response.status, JSON.stringify(data)).toBe(200);
  return data;
}
const newCode = async () => (await app("POST", "devices/code")).code as string;
const notes = () => ctx.db.listRecords({ type: "note" }).filter(({ properties }) => properties.device).reverse();
const state = (): PhoneState => handset.phone.state;
async function pair() {
  expect(await handset.phone.pair(await newCode(), "Phone")).toBeNull();
  expect(await handset.phone.asks()).toBe("waiting");
  await app("POST", `devices/waiting/${state().asked!.id}`);
  expect(await handset.phone.asks()).toBe("allowed");
  await quiet();
}
/** Nothing of the app is on its way any more. */
const quiet = () => vi.waitFor(() => { expect(state()).toMatchObject({ sending: false, looking: false }); });

beforeEach(async () => {
  said = []; asked = []; queried = []; way = "open"; cut = () => false;
  for (const name of ["log", "warn", "error"] as const) vi.spyOn(console, name).mockImplementation((...all) => { said.push(all.join(" ")); });
  folder = await mkdtemp(path.join(os.tmpdir(), "solum-phone-"));
  await mkdir(path.join(folder, "workspace"));
  ctx = await createSolumContext({ workspaceDir: path.join(folder, "workspace"), port: 0, seedDemo: false });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  // Only now, or solumd itself could get the port that was found.
  port = await freePort();
  await app("PATCH", "devices", { enabled: true, port, address: ADDRESS });
  handset = new Handset(path.join(folder, "phone.sqlite"), over);
  await handset.start();
});
afterEach(async () => {
  await quiet();
  handset.close();
  vi.restoreAllMocks();
  await ctx.deviceServer.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  await rm(folder, { recursive: true, force: true, maxRetries: 10 });
});

describe("the app on the phone with the real solumd", () => {
  it("is let in after the same number and a yes, and keeps its token only where passwords are", async () => {
    expect(await handset.phone.pair("https://example.com", "Phone")).toBe("no_code");
    const code = await newCode();
    expect(await handset.phone.pair(code, "Phone")).toBeNull();
    expect((await app("GET", "devices")).waiting).toMatchObject([{ id: state().asked!.id, check: state().asked!.check, name: "Phone", may: ["note", "today", "done", "ahead", "files", "chat", "records", "change"] }]);
    // Closed while the person walks to the computer.
    await handset.start();
    await app("POST", `devices/waiting/${state().asked!.id}`);
    expect(await handset.phone.asks()).toBe("allowed");
    await quiet();
    expect(state()).toMatchObject({ asked: undefined, computer: { address: ADDRESS, name: "Phone", may: ["note", "today", "done", "ahead", "files", "chat", "records", "change"] } });
    expect(await handset.phone.pair(code, "Phone")).toBe("used");
    const [token] = handset.kept.values();
    expect([handset.kept.size, token]).toEqual([1, expect.stringMatching(/^solum_device_/)]);
    for (const file of ["phone.sqlite", "phone.sqlite-wal"]) expect((await readFile(path.join(folder, file))).includes(token!.slice(13)), file).toBe(false);
  });

  it("says when the answer at the computer was no, and lets the computer of before go on", async () => {
    await pair();
    const { id } = state().computer!;
    expect(await handset.phone.pair(await newCode(), "Phone")).toBeNull();
    await app("DELETE", `devices/waiting/${state().asked!.id}`);
    expect(await handset.phone.asks()).toBe("refused");
    expect(state()).toMatchObject({ asked: undefined, computer: { id } });
    expect(handset.kept.size).toBe(1);
    handset.phone.write("Still here");
    await quiet();
    expect(notes().map(({ title }) => title)).toEqual(["Still here"]);
  });

  it("keeps twenty notes of a flight over a restart, and they are there once although answers are lost", async () => {
    await pair();
    way = "closed";
    for (let number = 1; number <= 20; number++) handset.phone.write(`Note ${number} #flight`);
    await quiet();
    expect(state()).toMatchObject({ trouble: "unreachable" });
    await handset.start();
    expect(state().notes).toHaveLength(20);
    // The computer saves the first one, and the phone does not hear of it. Then the app is closed again.
    way = "lost";
    await handset.phone.send();
    expect([state().notes.length, notes().length]).toEqual([20, 1]);
    await handset.start();
    way = "open";
    await handset.phone.open();
    expect(state()).toMatchObject({ notes: [], trouble: undefined });
    expect(notes().map(({ title }) => title)).toEqual(Array.from({ length: 20 }, (_, at) => `Note ${at + 1}`));
    expect(notes()[0]).toMatchObject({ tags: ["flight"], properties: { device: "Phone" } });
  });

  describe("records", () => {
    const allow = (kinds: string[], tags: string[] | null = null) => app("PATCH", `devices/${state().computer!.id}`, { reads: { kinds, tags } });
    const seen = () => handset.phone.records.state;
    const make = (title: string, body = "", type: "task" | "note" = "note", tags: string[] = []) => ctx.db.createRecord({ type, title, body, tags, status: "inbox", priority: "medium", provenance: "manual" });

    it("finds, opens and keeps what the person has chosen, and nothing of it after End", async () => {
      await pair();
      make("Herons", "They are **grey**."); make("Buy milk", "", "task"); const secret = make("Diary", "", "note", ["private"]);
      await handset.phone.records.look();
      expect(seen()).toMatchObject({ kinds: [], items: [], trouble: undefined });
      await allow(["note"]); await handset.phone.records.look();
      expect(seen().items.map(({ title }) => title).sort()).toEqual(["Diary", "Herons"]);
      await handset.phone.records.look("grey");
      expect(seen().items.map(({ title }) => title)).toEqual(["Herons"]);
      const [heron] = seen().items;
      await handset.phone.records.open(heron!.id); await handset.phone.records.open(secret.id);
      way = "closed"; await handset.start();
      await handset.phone.records.look(); await handset.phone.records.open(heron!.id);
      expect(seen()).toMatchObject({ trouble: "unreachable", open: { record: { body: "They are **grey**." }, trouble: "unreachable" } });
      expect(seen().kept.map(({ title }) => title)).toEqual(["Diary", "Herons"]);
      // Deleted there, it is gone here when it is looked at. What is not chosen any more goes with the next list.
      way = "open"; ctx.db.deleteRecord(heron!.id, "user"); await handset.phone.records.open(heron!.id);
      expect([seen().open, seen().kept.map(({ title }) => title)]).toMatchObject([{ record: undefined, trouble: "gone" }, ["Diary"]]);
      await allow(["task"]); await handset.phone.records.look("");
      expect([seen().items.map(({ title }) => title), seen().kept]).toEqual([["Buy milk"], []]);
      await handset.phone.records.open(seen().items[0]!.id);
      await app("DELETE", `devices/${state().computer!.id}`); await handset.phone.open(); await quiet();
      expect(seen()).toMatchObject({ kinds: undefined, items: [], kept: [], open: undefined });
    });

    it("scrolls through all of a long list, each of them once", async () => {
      await pair(); await allow(["note"]);
      for (let count = 0; count < 130; count++) make(`Note ${count}`);
      await handset.phone.records.look();
      expect([seen().items.length, seen().total]).toEqual([50, 130]);
      make("New");
      while (seen().next) await handset.phone.records.more();
      expect(new Set(seen().items.map(({ id }) => id)).size).toBe(seen().items.length);
      expect(seen().items.length).toBeGreaterThanOrEqual(130);
    });

    it("sends a change later, and shows both when it was changed there too", async () => {
      await pair(); await allow(["note", "task"]);
      const milk = make("Buy milk", "Two bottles", "task"), heron = make("Herons", "Grey");
      const saw = async (id: string) => { await handset.phone.records.open(id); return seen().open!.record!; };
      const first = await saw(milk.id), second = await saw(heron.id);
      way = "closed";
      handset.phone.records.change(first, { status: "done" }); handset.phone.records.change(first, { status: "done", title: "Buy oat milk" });
      handset.phone.records.change(second, { body: "Grey and tall" }); await quiet();
      expect(seen().changes).toMatchObject([{ change: { status: "done", title: "Buy oat milk" } }, { change: { body: "Grey and tall" } }]);
      ctx.db.updateRecord(heron.id, { body: "Grey and slow" }, "user");
      await handset.start(); way = "lost"; await handset.phone.open(); await quiet();
      way = "open"; await handset.phone.open(); await quiet();
      expect(ctx.db.getRecord(milk.id)).toMatchObject({ title: "Buy oat milk", status: "done", body: "Two bottles" });
      expect(seen().changes).toMatchObject([{ id: heron.id, change: { body: "Grey and tall" }, now: { body: "Grey and slow" } }]);
      expect(ctx.db.getRecord(heron.id)!.body).toBe("Grey and slow");
      handset.phone.records.choose(heron.id, true); await handset.phone.records.send();
      expect([ctx.db.getRecord(heron.id)!.body, seen().changes]).toEqual(["Grey and tall", []]);
      // Gone there: the words stay here until the person has read them.
      const third = await saw(heron.id); ctx.db.deleteRecord(heron.id, "user");
      handset.phone.records.change(third, { body: "Lost?" }); await handset.phone.records.send();
      expect(seen().changes).toMatchObject([{ change: { body: "Lost?" }, why: "gone" }]);
      handset.phone.records.choose(heron.id, false);
      expect(seen().changes).toEqual([]);
    });
  });

  it("keeps what is half written over a restart, on this phone only, until it is saved", async () => {
    await pair(); handset.phone.keepDraft("note", "Half a sent"); await handset.phone.open(); await quiet();
    await handset.start();
    expect([handset.phone.draft("note"), notes()]).toEqual(["Half a sent", []]);
    handset.phone.keepDraft("note", "");
    await handset.start();
    expect(handset.phone.draft("note")).toBe("");
  });

  it("stops asking after End, says so, and loses nothing. The next pairing sends what was never sent, and asks about the rest", async () => {
    await pair();
    way = "lost"; handset.phone.write("Perhaps there"); await quiet();
    way = "closed"; handset.phone.write("Not sent"); await quiet();
    way = "open";
    await app("DELETE", `devices/${state().computer!.id}`);
    await handset.phone.open();
    expect(state()).toMatchObject({ trouble: "ended", dueTrouble: "ended", computer: { ended: true }, due: undefined });
    expect([state().notes.length, handset.kept.size]).toEqual([2, 0]);
    asked = [];
    await handset.phone.open(); handset.phone.write("Written afterwards"); await quiet();
    expect(asked).toEqual([]);

    await pair();
    expect(notes().map(({ title }) => title)).toEqual(["Perhaps there", "Not sent", "Written afterwards"]);
    expect(state().notes).toMatchObject([{ text: "Perhaps there", unsure: true }]);
    handset.phone.drop(state().notes[0]!.key);
    expect(state().notes).toEqual([]);
  });

  it("changes a note only while it was never sent", async () => {
    way = "closed";
    const key = handset.phone.write("Mlik")!;
    expect(handset.phone.rewrite(key, "Milk")).toBe(true);
    way = "open"; await pair();
    expect(notes().map(({ title }) => title)).toEqual(["Milk"]);
    way = "lost"; const sent = handset.phone.write("On its way")!; await quiet();
    expect(handset.phone.rewrite(sent, "Another text")).toBe(false);
    way = "open"; await handset.phone.send();
    expect(notes().map(({ title }) => title)).toEqual(["Milk", "On its way"]);
  });

  it("shows what is due, with the day of the phone, and asks for it again only when it is another list", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2030, 0, 2, 12) });
    try {
      ctx.db.createRecord({ type: "task", title: "Late", dueAt: "2030-01-01", provenance: "user_direct" });
      ctx.db.createRecord({ type: "event", title: "Dinner", startAt: new Date(2030, 0, 2, 19).toISOString(), provenance: "user_direct" });
      await pair();
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      expect(state().due).toMatchObject({ day: "2030-01-02", timeZone: zone, at: expect.any(Number), items: [{ title: "Late", overdue: true }, { title: "Dinner", overdue: false }] });
      // The lists go with the time zone of the phone, so that the computer reads their days there (#902).
      expect(queried).toEqual(expect.arrayContaining([`GET /v1/today?timeZone=${encodeURIComponent(zone)}`, `GET /v1/ahead?timeZone=${encodeURIComponent(zone)}`]));
      const { etag, at } = state().due!;
      expect(new Date(at).getHours()).toBe(12);
      vi.setSystemTime(new Date(2030, 0, 2, 13));
      await handset.phone.look();
      expect(state().due).toMatchObject({ etag, items: [{ title: "Late" }, { title: "Dinner" }] });
      expect(new Date(state().due!.at).getHours()).toBe(13);
      vi.setSystemTime(new Date(2030, 0, 3, 0, 1));
      way = "closed"; await handset.phone.look();
      expect([state().dueTrouble, isOfToday(state().due!, Date.now())]).toEqual(["unreachable", false]);
    } finally { vi.useRealTimers(); }
  });

  it("keeps a note when the right was taken away, forgets the list of what is due, and can ask for the right", async () => {
    await pair();
    const { id } = state().computer!;
    for (const right of ["note", "today"]) await app("PATCH", `devices/${id}`, { right, allowed: false });
    handset.phone.write("Waits"); await quiet(); await handset.phone.look();
    expect(state()).toMatchObject({ trouble: "not_allowed", dueTrouble: "not_allowed", computer: { may: ["done", "ahead", "files", "chat", "records", "change"] }, due: undefined, notes: [{ text: "Waits" }] });
    expect(state().notes[0]!.sentAs).toBeUndefined();
    // The person has just said no.
    expect(await handset.phone.askFor("note")).toBe("lately");
    await app("PATCH", `devices/${id}`, { right: "note", allowed: true });
    expect(await handset.phone.askFor("note")).toBe("allowed");
    await quiet();
    expect([state().notes.length, notes().map(({ title }) => title)]).toEqual([0, ["Waits"]]);
  });

  it("checks a task off without a connection, once, and what the user has decided since on the computer counts", async () => {
    const late = ctx.db.createRecord({ type: "task", title: "Late", dueAt: "2020-01-01", status: "in_progress", provenance: "user_direct" }), other = ctx.db.createRecord({ type: "task", title: "Other", dueAt: "2020-01-01", provenance: "user_direct" });
    const status = (id: string) => ctx.db.getRecord(id)!.status;
    await pair();
    way = "closed";
    handset.phone.check(late.id, true); handset.phone.check(other.id, true); handset.phone.check(other.id, false);
    await quiet(); await handset.start();
    await handset.phone.open();
    expect(state()).toMatchObject({ checked: { [late.id]: { done: true, waits: true } }, checkTrouble: "unreachable" });
    expect(Object.keys(state().checked)).toEqual([late.id]);
    // The computer does it, and the phone does not hear of it. Then the user opens the task again there.
    way = "lost"; await handset.phone.send();
    expect(status(late.id)).toBe("done");
    ctx.db.updateRecord(late.id, { status: "todo" });
    way = "open"; await handset.phone.send();
    expect([status(late.id), status(other.id)]).toEqual(["todo", other.status]);
    expect(state().checked).toEqual({ [late.id]: { done: false, waits: false } });
    handset.phone.check(late.id, true); await quiet();
    expect([status(late.id), state().checked[late.id]]).toEqual(["done", { done: true, waits: false }]);
    await handset.phone.look();
    expect([state().checked, state().due!.items.map(({ title }) => title)]).toEqual([{}, ["Other"]]);
  });

  it("shows the next two weeks only with their right, and sends a check also while notes are switched off", async () => {
    const day = (days: number) => new Date(Date.now() + days * 86_400_000).toLocaleDateString("sv-SE");
    ctx.db.createRecord({ type: "event", title: "Trip", startAt: day(3), endAt: day(4), provenance: "user_direct" });
    const { id } = ctx.db.createRecord({ type: "task", title: "Due", dueAt: day(0), provenance: "user_direct" });
    await pair();
    expect(daysAhead(state().ahead!, Intl.DateTimeFormat().resolvedOptions().timeZone, Date.now())).toMatchObject([{ day: day(3), items: [{ title: "Trip" }] }]);
    const device = state().computer!.id;
    for (const right of ["note", "ahead"]) await app("PATCH", `devices/${device}`, { right, allowed: false });
    handset.phone.write("Waits"); handset.phone.check(id, true); await quiet();
    expect(state()).toMatchObject({ trouble: "not_allowed", checkTrouble: undefined, notes: [{ text: "Waits" }], ahead: undefined, checked: { [id]: { done: true, waits: false } } });
    asked = []; await handset.phone.look();
    expect(asked).toEqual(["GET /v1/today"]);
  });

  it("knows when to tell what is due without a connection, and takes that back when it was done on the computer", async () => {
    const later = new Date(Date.now() + 5 * 3_600_000), day = new Date(Date.now() + 3 * 86_400_000), of = (at: Date) => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
    const call = ctx.db.createRecord({ type: "task", title: "Call the bank", dueAt: later.toISOString(), provenance: "user_direct" }), tax = ctx.db.createRecord({ type: "task", title: "Tax", dueAt: of(day), provenance: "user_direct" });
    await pair();
    const told = () => remindersOf(state(), Date.now()).map(({ title, at }) => [title, at]);
    expect(told()).toEqual([]);
    handset.phone.setRemind(true);
    await handset.start(); way = "closed";
    expect(told()).toEqual([["Call the bank", later.getTime()], ["Tax", new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9).getTime()]]);
    ctx.db.updateRecord(call.id, { status: "done" }, "user");
    way = "open"; await handset.phone.open(); await quiet();
    expect([told().map(([title]) => title), isOver(call.id, state()), isOver(tax.id, state())]).toEqual([["Tax"], true, false]);
  });

  it("sends the photos of a note in parts, goes on after a break, and makes one note of them", async () => {
    await pair();
    const big = new Uint8Array(5_000_000).map((_, index) => index % 251), small = new Uint8Array([1, 2, 3]);
    handset.stored.set("a.bin", big); handset.stored.set("b.bin", small);
    way = "closed";
    handset.phone.write("The harbor #trip", [{ name: "harbor.bin", place: "a.bin", size: big.length }, { name: "b.bin", place: "b.bin", size: 3 }]);
    await quiet();
    expect(state()).toMatchObject({ trouble: "unreachable", notes: [{ text: "The harbor #trip", files: [{ name: "harbor.bin" }, { name: "b.bin" }] }] });
    await handset.start();
    // The line breaks after the first part of the first one.
    let parts = 0; cut = (method) => method === "PUT" && ++parts === 2;
    way = "open"; await handset.phone.open(); await quiet();
    expect(state().trouble).toBe("unreachable"); expect(handset.stored.size).toBe(2);
    cut = () => false;
    await handset.phone.open(); await quiet();
    expect([state().notes, handset.stored.size, parts]).toEqual([[], 0, 2]);
    const [note, ...more] = notes();
    expect([more, note!.title, note!.tags]).toEqual([[], "The harbor", ["trip"]]);
    const kept = await Promise.all((await readdir(path.join(folder, "workspace"), { recursive: true, withFileTypes: true })).filter((file) => file.isFile() && !/^solum\.db/.test(file.name)).map((file) => readFile(path.join(file.parentPath, file.name))));
    for (const bytes of [big, small]) expect(kept.filter((one) => one.equals(Buffer.from(bytes)))).toHaveLength(1);
    // Three parts, and none of them twice.
    expect(asked.filter((one) => one.startsWith("PUT")).length).toBeLessThanOrEqual(5);
  });

  it("asks before a film goes with its place, and sends the note alone when the person says no", async () => {
    await pair();
    const film = new Uint8Array([0, 0, 0, 24, ...Buffer.from("ftypisom"), 0, 0, 2, 0, ...Buffer.from("isommp42"), ...new Uint8Array(100)]);
    for (const place of ["one", "two", "three"]) handset.stored.set(place, film);
    handset.phone.write("At the lake", [{ name: "lake.mp4", place: "one", size: film.length }]); await quiet();
    expect(state()).toMatchObject({ trouble: undefined, notes: [{ files: [{ name: "lake.mp4", why: "place" }] }] });
    // Nothing of it is on the computer, so it can still be changed, and other notes go past it.
    expect(state().notes[0]!.sentAs).toBeUndefined();
    handset.phone.write("Another"); await quiet();
    expect(notes().map(({ title }) => title)).toEqual(["Another"]);
    handset.phone.decideFile(state().notes[0]!.files[0]!.key, false); await quiet();
    expect([notes().map(({ title }) => title).sort(), state().notes, handset.stored.has("one")]).toEqual([["Another", "At the lake"], [], false]);
    handset.phone.write("", [{ name: "pond.mp4", place: "two", size: film.length }]); await quiet();
    handset.phone.decideFile(state().notes[0]!.files[0]!.key, true); await quiet();
    expect([notes().length, state().notes]).toEqual([3, []]);
    // Deleted here, its photo goes too.
    way = "closed"; handset.phone.write("", [{ name: "sea.mp4", place: "three", size: film.length }]); await quiet();
    handset.phone.drop(state().notes[0]!.key);
    expect([state().notes, handset.stored.size]).toEqual([[], 0]);
  });

  it("says of what was spoken that it was, so that the computer writes down the words", async () => {
    await pair();
    const said = new Uint8Array(44); said.set(Buffer.from("RIFF\x24\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data\0\0\0\0", "latin1"));
    handset.stored.set("said", said);
    handset.phone.write("", [{ name: "Spoken note.wav", place: "said", size: said.length, spoken: true }]); await quiet();
    expect([state().notes, notes().length]).toEqual([[], 1]);
    expect(notes()[0]!.body).toContain("There is no text of “Spoken note.wav” yet.");
  });

  it("goes past a file that it cannot read any more, says which, and sends the rest", async () => {
    await pair();
    handset.stored.set("cut", new Uint8Array([1, 2])); handset.stored.set("good", new Uint8Array([7, 8, 9]));
    handset.phone.write("Lost", [{ name: "lost.bin", place: "lost", size: 5 }, { name: "good.bin", place: "good", size: 3 }]);
    handset.phone.write("Damaged", [{ name: "cut.bin", place: "cut", size: 5 }]);
    handset.phone.write("Behind them"); await quiet();
    expect(state()).toMatchObject({ trouble: undefined, fileTrouble: undefined, notes: [{ text: "Lost", files: [{ name: "lost.bin", why: "unreadable" }] }, { text: "Damaged", files: [{ name: "cut.bin", why: "unreadable" }] }] });
    expect(notes().map(({ title }) => title).sort()).toEqual(["Behind them", "Lost"]);
    // Nothing of the second is there, so what was written goes when the person leaves the file out.
    for (const { files: [file] } of state().notes) handset.phone.decideFile(file!.key, false);
    await quiet();
    expect([state().notes, notes().map(({ title }) => title).sort(), handset.stored.size]).toEqual([[], ["Behind them", "Damaged", "Lost"], 0]);
  });

  it("knows which files it still needs", () => {
    way = "closed";
    handset.phone.write("Waits", [{ name: "a.jpg", place: "a", size: 1 }]);
    handset.phone.keepDraft("photos", JSON.stringify([{ name: "b.jpg", place: "b", size: 1 }]));
    expect([...handset.phone.places()].sort()).toEqual(["a", "b"]);
    handset.phone.drop(state().notes[0]!.key); handset.phone.keepDraft("photos", "");
    expect(handset.phone.places().size).toBe(0);
  });

  it("goes on with the notes while photos are not allowed", async () => {
    await pair();
    await app("PATCH", `devices/${state().computer!.id}`, { right: "files", allowed: false });
    handset.stored.set("p", new Uint8Array([1]));
    handset.phone.write("With a photo", [{ name: "p.bin", place: "p", size: 1 }]); handset.phone.write("Without"); await quiet();
    expect(state()).toMatchObject({ trouble: undefined, fileTrouble: "not_allowed", notes: [{ text: "With a photo" }] });
    expect(notes().map(({ title }) => title)).toEqual(["Without"]);
  });

  it("goes on with the others when the computer does not take one", async () => {
    way = "closed";
    expect(handset.phone.write("a".repeat(NOTE_LIMIT + 1))).toBeNull();
    expect(handset.phone.write(" \n ")).toBeNull();
    // One of a later or earlier version of the app, that Solum does not take.
    handset.phone.write("Before\0 it"); handset.phone.write("After it"); await quiet();
    const file = sqlOf(handset.file);
    file.run("UPDATE notes SET text = ' ' WHERE text = 'Before it'"); file.close();
    way = "open"; await pair();
    expect(state().notes).toMatchObject([{ text: " ", refused: true }]);
    expect(notes().map(({ title }) => title)).toEqual(["After it"]);
  });

  it("writes no note, title or token into a log", async () => {
    ctx.db.createRecord({ type: "task", title: "Very private", dueAt: "2020-01-01", provenance: "user_direct" });
    await pair();
    for (const now of ["lost", "closed", "open"] as const) { way = now; handset.phone.write("My secret"); await handset.phone.open(); await quiet(); }
    await app("DELETE", `devices/${state().computer!.id}`); await handset.phone.open();
    expect(said.join("\n")).not.toMatch(/My secret|Very private|solum_device_|solum_pair_/);
  });
});
