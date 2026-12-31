import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import { resolveLocale } from "../../desktop/src/i18n";
import { en } from "../../desktop/src/i18n/locales/en";
import { readCode } from "../src/phone/code";
import { aheadListOf, dayIn, dayOn, daysAhead, dueListOf, isOfToday, moved, timeOf, type AheadItem, type DueItem, type DueList } from "../src/phone/due";
import { isOver, remindersOf } from "../src/phone/reminders";
import { ask, Unreachable, type Fetch } from "../src/phone/requests";
import { noteOf } from "../src/phone/shared";
import type { Computer, Right } from "../src/phone/phone";

describe("the day of a task in the form", () => {
  it("is the one on the clock of the phone, and its time stays when the day moves", () => {
    vi.stubEnv("TZ", "Asia/Seoul");
    try {
      // 08:00 in Seoul is still the day before in UTC.
      const at = "2030-01-01T23:00:00.000Z";
      expect(dayOn(at)).toBe("2030-01-02");
      expect(moved("2030-01-05", at)).toBe("2030-01-04T23:00:00.000Z");
      expect(moved("2030-01-02", at)).toBe(at);
      expect(dayOn("2030-01-02T08:00:00+09:00")).toBe("2030-01-02");
      // A day alone is that day everywhere and gets no time.
      expect([dayOn("2030-01-02"), moved("2030-01-05", "2030-01-02"), moved("2030-01-05")]).toEqual(["2030-01-02", "2030-01-05", "2030-01-05"]);
      // The clock counts, also over a change of it, and from the last day of a month.
      vi.stubEnv("TZ", "Europe/Berlin");
      expect(moved("2030-04-10", "2030-03-30T07:00:00.000Z")).toBe("2030-04-10T06:00:00.000Z");
      expect(moved("2030-02-10", "2030-01-31T07:00:00.000Z")).toBe("2030-02-10T07:00:00.000Z");
    } finally { vi.unstubAllEnvs(); }
  });
});

describe("the reminders of this phone", () => {
  const now = Date.parse("2030-01-02T10:00:00Z"), at = now - 60_000;
  const item = (id: string, tell?: string, more = {}) => ({ id, type: "task" as const, title: id, allDay: false, done: false, dueAt: "2030-01-02T15:00:00Z", ...(tell && { tell }), ...more });
  const ahead = (...items: ReturnType<typeof item>[]) => ({ until: "2030-01-16T00:00:00Z", items, more: false, at });
  const told = (state: Partial<Parameters<typeof remindersOf>[0]>) => remindersOf({ remind: true, checked: {}, ...state }, now).map(({ id }) => id);
  it("are what the computer says is told later, the next one first, and nothing while they are off", () => {
    const list = ahead(item("late", "2030-01-02T15:00:00.000Z"), item("soon", "2030-01-02T11:00:00.000Z"), item("past", "2030-01-02T09:00:00.000Z"), item("quiet"), item("done", "2030-01-02T12:00:00.000Z", { done: true }), item("strange", "tomorrow"));
    expect(told({ ahead: list })).toEqual(["soon", "late"]);
    expect(told({ ahead: list, remind: false })).toEqual([]);
    expect(told({})).toEqual([]);
    // Done here a moment ago, or opened again.
    expect(told({ ahead: list, checked: { soon: { done: true, waits: true }, done: { done: false, waits: false } } })).toEqual(["done", "late"]);
  });
  it("have a time on the clock for a whole day, wherever the phone is", () => {
    const [one] = remindersOf({ remind: true, checked: {}, ahead: ahead(item("tax", "2030-01-05T09:00", { allDay: true, dueAt: "2030-01-05" })) }, now);
    expect(one).toEqual({ id: "tax", type: "task", check: false, title: "tax", at: new Date(2030, 0, 5, 9).getTime(), begins: "2030-01-05", known: at, clock: { year: 2030, month: 1, day: 5, hour: 9, minute: 0 } });
  });
  it("can be checked off only by a phone that may", () => {
    const list = ahead(item("task", "2030-01-02T11:00:00.000Z"), item("event", "2030-01-02T12:00:00.000Z", { type: "event", startAt: "2030-01-02T12:00:00.000Z" })), may = (...rights: Right[]) => remindersOf({ remind: true, checked: {}, ahead: list, computer: { may: rights } as Computer }, now).map(({ check }) => check);
    expect(may("today", "ahead", "done")).toEqual([true, false]);
    expect(may("today", "ahead")).toEqual([false, false]);
  });
  it("go by the newer of the two lists, and are as many as a phone keeps", () => {
    const due = (when: number, ...items: object[]) => ({ day: "2030-01-02", timeZone: "UTC", items: items as DueItem[], more: false, at: when });
    const [moved, before] = [item("a", "2030-01-02T18:00:00.000Z"), item("a", "2030-01-02T11:00:00.000Z")];
    const when = (when: number) => remindersOf({ remind: true, checked: {}, ahead: ahead(before), due: due(when, moved) }, now)[0]!.at;
    expect([when(at + 1), when(at - 1)]).toEqual([Date.parse(moved.tell!), Date.parse(before.tell!)]);
    const many = Array.from({ length: 80 }, (_, index) => item(`${index}`, new Date(now + (80 - index) * 60_000).toISOString()));
    expect(told({ ahead: ahead(...many) })).toEqual(many.map(({ id }) => id).reverse().slice(0, 60));
  });
  it("can go from the screen when it was done, or when no list has it", () => {
    const list = ahead(item("open"), item("done", undefined, { done: true }));
    expect(["open", "done", "gone"].map((id) => isOver(id, { ahead: list, checked: {} }))).toEqual([false, true, true]);
    expect(isOver("open", { ahead: list, checked: { open: { done: true, waits: true } } })).toBe(true);
  });
});

describe("the code of the computer", () => {
  const code = (address: string, more = "") => `solum://pair?v=1&address=${encodeURIComponent(address)}&secret=solum_pair_abcdefghijklmnop${more}`;
  it("is read from the camera or a paste", () => {
    expect(readCode(` ${code("https://my-mac.tail1234.ts.net:9443")}\n`)).toEqual({ address: "https://my-mac.tail1234.ts.net:9443", secret: "solum_pair_abcdefghijklmnop" });
    expect(readCode(code("https://mac.ts.net/"))?.address).toBe("https://mac.ts.net");
    // The computer can be reached in two networks at home as well.
    expect(readCode(code("https://mac.ts.net", "&home=192.168.1.23%3A47824&home=10.0.0.5%3A47824&key=abc"))?.address).toBe("https://mac.ts.net");
  });
  it.each(["", "https://my-mac.ts.net", "solum://expo-sharing", "solum://pair", code("http://my-mac.ts.net"), code("https://me:x@my-mac.ts.net"), code("https://my-mac.ts.net/x"), code("https://my-mac.ts.net?x"), code("https://a.ts.net\\@evil.example"), code("https://a.ts.net", "&address=https%3A%2F%2Fevil.example"), code("https://a.ts.net").replace("v=1", "v=2"), code("https://a.ts.net").replace("abcdefghijklmnop", ""), "solum://pair?v=1&address=%E0%A4%A&secret=solum_pair_abcdefghijklmnop"])("is nothing else: %s", (text) => {
    expect(readCode(text)).toBeNull();
  });
});

describe("what is due", () => {
  const list = (more: Partial<DueList> = {}): DueList => ({ day: "2030-01-02", timeZone: "Asia/Seoul", items: [], more: false, at: 0, ...more });
  it("belongs to the day of the computer, wherever the phone is", () => {
    // Half past midnight in Seoul is the afternoon of the day before in London.
    const moment = Date.parse("2030-01-02T00:30:00+09:00");
    expect([dayIn("Asia/Seoul", moment), dayIn("Europe/London", moment)]).toEqual(["2030-01-02", "2030-01-01"]);
    expect([isOfToday(list(), moment), isOfToday(list(), moment - 3_600_000), isOfToday(list({ timeZone: "Nowhere/Else" }), moment)]).toEqual([true, false, false]);
  });
  it("shows a time, and the day of what is of another one", () => {
    const item = (when: object) => ({ id: "1", type: "task" as const, title: "x", overdue: false, ...when });
    expect(timeOf(item({ dueAt: "2030-01-02" }), list())).toEqual({});
    expect(timeOf(item({ dueAt: "2029-12-30" }), list())).toEqual({ another: "2029-12-30" });
    expect(timeOf(item({ startAt: "2030-01-02T19:00:00+09:00" }), list())).toEqual({ at: "2030-01-02T10:00:00.000Z" });
    expect(timeOf(item({ dueAt: "2030-01-01T23:00:00+09:00" }), list())).toEqual({ at: "2030-01-01T14:00:00.000Z", another: "2030-01-01" });
    expect([timeOf(item({ dueAt: "soon" }), list()), timeOf(item({}), list())]).toEqual([{}, {}]);
  });
  it("takes only what it knows, and says that there is more", () => {
    expect(dueListOf({ day: "2030-01-02", timeZone: "UTC", items: [{ id: "1", type: "task", title: "a", overdue: true }, { id: "2", type: "of later", title: "b" }, null], more: false }, 5)).toMatchObject({ items: [{ id: "1" }], more: true, at: 5 });
    expect([dueListOf({}, 1), dueListOf({ day: "today", timeZone: "UTC", items: [] }, 1)]).toEqual([null, null]);
  });
});

describe("the next two weeks", () => {
  const item = (id: string, more: Partial<AheadItem>): AheadItem => ({ id, type: "event", title: id, allDay: false, done: false, ...more });
  const shown = (items: AheadItem[], zone = "Asia/Seoul", now = "2030-01-02T12:00:00+09:00") => daysAhead({ until: "2030-01-15T15:00:00Z", items, more: false, at: 0 }, zone, Date.parse(now)).map(({ day, items }) => [day, items.map(({ id, at }) => (at ? `${id} ${at}` : id))]);
  it("stand under their day, a whole day everywhere under the same one and a moment in the zone of the phone", () => {
    const items = [item("today", { startAt: "2030-01-02T20:00:00+09:00" }), item("done", { type: "task", dueAt: "2030-01-04", allDay: true, done: true }), item("task", { type: "task", dueAt: "2030-01-05", allDay: true }), item("early", { startAt: "2030-01-05T00:30:00+09:00" })];
    expect(shown(items)).toEqual([["2030-01-05", ["task", "early 2030-01-05T00:30:00+09:00"]]]);
    expect(shown(items, "Europe/London")).toEqual([["2030-01-04", ["early 2030-01-05T00:30:00+09:00"]], ["2030-01-05", ["task"]]]);
  });
  it("have under tomorrow what has begun before and goes on, and not what ends at midnight", () => {
    expect(shown([item("trip", { allDay: true, startAt: "2030-01-01", endAt: "2030-01-04" }), item("over", { allDay: true, startAt: "2030-01-01", endAt: "2030-01-02" }), item("party", { startAt: "2030-01-02T20:00:00+09:00", endAt: "2030-01-03T02:00:00+09:00" }), item("late", { startAt: "2030-01-02T20:00:00+09:00", endAt: "2030-01-03T00:00:00+09:00" })])).toEqual([["2030-01-03", ["trip", "party"]]]);
  });
  it("take only what is known", () => {
    expect(aheadListOf({ until: "2030-01-15T15:00:00Z", items: [item("a", { startAt: "2030-01-05" }), item("without", {}), { id: 1 }], more: false }, 3)).toMatchObject({ items: [{ id: "a" }], more: true, at: 3 });
    expect([aheadListOf({}, 1), aheadListOf({ until: "soon", items: [] }, 1)]).toEqual([null, null]);
  });
});

describe("what another app shares", () => {
  const text = (value: string) => ({ value, shareType: "text" }), url = (value: string) => ({ value, shareType: "url" });
  it("becomes a title and an address", () => {
    expect(noteOf([url("https://a.example/x"), text("A page")])).toBe("A page\nhttps://a.example/x");
    expect(noteOf([text("A page"), text("“A sentence”\n https://a.example/x"), url("https://a.example/x")])).toBe("A page\n“A sentence”\n https://a.example/x");
    expect(noteOf([url("https://a.example/x"), url("https://a.example/x")])).toBe("https://a.example/x");
    expect(noteOf([{ value: "file:///x.jpg", shareType: "image" }, text("  ")])).toBe("");
  });
});

describe("a request", () => {
  const answer = (status: number, text: string): Fetch => async () => ({ status, headers: { get: () => null }, text: async () => text });
  it("has come to nobody when it is not Solum that answers", async () => {
    for (const fetch of [answer(502, "Bad Gateway"), answer(200, "<html>Sign in to the Wi-Fi"), answer(200, "[]"), async () => { throw new TypeError("https://a.example solum_device_x"); }]) {
      const error = await ask(fetch as Fetch, "https://a.example", "GET", "/v1/today", { token: "solum_device_x" }).catch((error: unknown) => error);
      expect(error).toBeInstanceOf(Unreachable);
      expect(String(error)).toBe("Error");
    }
    expect((await ask(answer(304, ""), "https://a.example", "GET", "/v1/today")).status).toBe(304);
  });
  it("does not wait forever", async () => {
    vi.useFakeTimers();
    try {
      const never: Fetch = (_, { signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
      const asked = ask(never, "https://a.example", "GET", "/v1/today").catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(await asked).toBeInstanceOf(Unreachable);
    } finally { vi.useRealTimers(); }
  });
});

describe("the language of the phone", () => {
  it("is found by an engine that has no Intl.Locale, as Hermes, as by one that has it", () => {
    const tags = [["ko-KR"], ["ko"], ["ja-JP"], ["zh-Hant-TW"], ["zh-TW"], ["zh-Hans-CN"], ["zh-CN"], ["zh"], ["zh-Hans-HK"], ["zh-HK"], ["pt-PT"], ["de-AT"], ["fi-FI", "ko-KR"], ["fi-FI"], ["en-GB"], []];
    const found = () => tags.map((all) => resolveLocale("system", all)), usual = found();
    expect(usual).toEqual(["ko", "ko", "ja", "zh-Hant", "zh-Hant", "zh-Hans", "zh-Hans", "zh-Hans", "zh-Hans", "zh-Hant", "pt-BR", "de", "ko", "en", "en", "en"]);
    vi.stubGlobal("Intl", { ...Object.fromEntries(Object.getOwnPropertyNames(Intl).map((name) => [name, (Intl as unknown as Record<string, unknown>)[name]])), Locale: undefined });
    try { expect(found()).toEqual(usual); } finally { vi.unstubAllGlobals(); }
  });
});

describe("the texts of the desktop app", () => {
  const { fewer, sources } = createRequire(import.meta.url)("../metro.texts.js") as { fewer(catalog: string, used: string): string; sources(): string };
  it.each(["en", "ko", "ja"])("go into this app only where it shows them: %s", (language) => {
    const catalog = readFileSync(`../desktop/src/i18n/locales/${language}.ts`, "utf8"), used = sources(), left = fewer(catalog, used);
    const shown = Object.keys(en).filter((key) => used.includes(JSON.stringify(key)));
    expect(shown.length).toBeGreaterThan(50);
    for (const key of shown) expect(left).toContain(`  ${JSON.stringify(key)}: `);
    // The frame of the file stays, and hardly anything else.
    expect(left.split("\n").length).toBeLessThan(shown.length + 40);
    expect(left).toContain("export const");
  });
});

it("builds the packages that this app changes from their source for Android, where they come built already", () => {
  const patched = [...readFileSync("pnpm-workspace.yaml", "utf8").matchAll(/^  (\S+): patches\//gm)].map(([, name]) => name);
  expect(patched).toEqual(["expo-sharing"]);
  expect(JSON.parse(readFileSync("package.json", "utf8")).expo.autolinking.android.buildFromSource).toEqual(patched);
});
