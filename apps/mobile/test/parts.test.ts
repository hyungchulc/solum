import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import { resolveLocale } from "../../desktop/src/i18n";
import { en } from "../../desktop/src/i18n/locales/en";
import { readCode } from "../src/phone/code";
import { dayIn, dueListOf, isOfToday, timeOf, type DueList } from "../src/phone/due";
import { ask, Unreachable, type Fetch } from "../src/phone/requests";
import { noteOf } from "../src/phone/shared";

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
