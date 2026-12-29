import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HERO_EXPERIMENT } from "../functions/_lib/ab.config";
import { assign, drawVariant, isCrawler, overrideVariant, pageAttributes, slotHtml, statsSql, storedVariant } from "../functions/_lib/ab";

const url = (q = "") => new URL("https://solum.sh/ko/" + q);
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Safari/605.1.15";
const MIGRATIONS = ["0001_init.sql", "0002_waitlist_platforms.sql", "0003_ab_tests.sql"];

function freshDb() {
  const db = new DatabaseSync(":memory:");
  for (const m of MIGRATIONS) db.exec(readFileSync(new URL("../migrations/" + m, import.meta.url), "utf8"));
  return db;
}

describe("assignment stability", () => {
  it("draws by weight deterministically from the random source", () => {
    expect(drawVariant(HERO_EXPERIMENT, () => 0.1)).toBe("a");
    expect(drawVariant(HERO_EXPERIMENT, () => 0.9)).toBe("b");
  });

  it("gives a new visitor one variant and asks to store it", () => {
    const a = assign(HERO_EXPERIMENT, { url: url(), cookie: null, userAgent: UA }, () => 0.8);
    expect(a).toEqual({ variant: "b", fresh: true, preview: false, setCookie: true });
  });

  it("keeps a returning visitor on the stored variant whatever the draw would be", () => {
    for (const r of [0.01, 0.5, 0.99]) {
      const a = assign(HERO_EXPERIMENT, { url: url(), cookie: "solum_lang=ko; solum_ab=hero.b", userAgent: UA }, () => r);
      expect(a.variant).toBe("b");
      expect(a.fresh).toBe(false);
      expect(a.setCookie).toBe(false);
    }
    expect(storedVariant("solum_ab=other.b", HERO_EXPERIMENT)).toBeNull();
    expect(storedVariant("solum_ab=hero.z", HERO_EXPERIMENT)).toBeNull();
  });

  it("serves control to crawlers and stores nothing", () => {
    for (const ua of ["Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", "facebookexternalhit/1.1", null]) {
      const a = assign(HERO_EXPERIMENT, { url: url("?v=b"), cookie: "solum_ab=hero.b", userAgent: ua }, () => 0.9);
      expect(a).toEqual({ variant: "a", fresh: false, preview: false, setCookie: false });
    }
    expect(isCrawler(UA)).toBe(false);
  });
});

describe("query override", () => {
  it("forces a variant for preview without storing or counting it", () => {
    const a = assign(HERO_EXPERIMENT, { url: url("?v=b"), cookie: "solum_ab=hero.a", userAgent: UA });
    expect(a).toEqual({ variant: "b", fresh: false, preview: true, setCookie: false });
    expect(overrideVariant(url("?v=A"), HERO_EXPERIMENT)).toBe("a");
  });

  it("marks preview visits in the page attributes, including a same-variant preview", () => {
    const same = assign(HERO_EXPERIMENT, { url: url("?v=a"), cookie: "solum_ab=hero.a", userAgent: UA });
    expect(pageAttributes(HERO_EXPERIMENT, same)).toEqual({ "data-ab": "hero.a", "data-ab-preview": "1" });
    const organic = assign(HERO_EXPERIMENT, { url: url(), cookie: "solum_ab=hero.a", userAgent: UA });
    expect(pageAttributes(HERO_EXPERIMENT, organic)).toEqual({ "data-ab": "hero.a", "data-ab-preview": "0" });
  });

  it("ignores unknown override values", () => {
    expect(overrideVariant(url("?v=zzz"), HERO_EXPERIMENT)).toBeNull();
    const a = assign(HERO_EXPERIMENT, { url: url("?v=zzz"), cookie: "solum_ab=hero.b", userAgent: UA });
    expect(a.variant).toBe("b");
    expect(a.preview).toBe(false);
  });

  it("defines variant B copy in Korean and English", () => {
    const b = HERO_EXPERIMENT.variants.find((v) => v.id === "b")!;
    expect(b.copy.ko["hero.titleA"]).toBe("또 소개하지 마세요.");
    expect(b.copy.ko["hero.titleB"]).toBe("이미 알아요.");
    expect(b.copy.en["hero.titleA"]).toBe("Don't introduce yourself.");
    expect(slotHtml("<b>&")).toBe('<span class="lead-line">&lt;b&gt;&amp;</span>');
  });
});

describe("stats query", () => {
  it("reports exposures, sign-ups and conversion per variant", () => {
    const db = freshDb();
    const exp = db.prepare(
      "INSERT INTO ab_exposures (experiment, variant, locale, day, count) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET count = count + excluded.count",
    );
    exp.run("hero", "a", "ko", "2026-12-29", 30);
    exp.run("hero", "a", "en", "2026-12-29", 10);
    exp.run("hero", "b", "ko", "2026-12-29", 20);
    exp.run("hero", "b", "ko", "2026-12-30", 20);
    const add = db.prepare("INSERT INTO waitlist (email, ab_experiment, ab_variant) VALUES (?, ?, ?)");
    for (let i = 0; i < 4; i++) add.run("a" + i + "@example.com", "hero", "a");
    for (let i = 0; i < 6; i++) add.run("b" + i + "@example.com", "hero", "b");
    add.run("none@example.com", null, null);

    const rows = db.prepare(statsSql(HERO_EXPERIMENT)).all() as Record<string, unknown>[];
    expect(rows.map((r) => ({ ...r }))).toEqual([
      { variant: "a", exposures: 40, signups: 4, conversion_pct: 10 },
      { variant: "b", exposures: 40, signups: 6, conversion_pct: 15 },
    ]);
  });

  it("lists every variant with null conversion when nothing was recorded", () => {
    const db = freshDb();
    const rows = db.prepare(statsSql(HERO_EXPERIMENT)).all() as { variant: string; conversion_pct: number | null }[];
    expect(rows.map((r) => r.variant)).toEqual(["a", "b"]);
    expect(rows.every((r) => r.conversion_pct === null)).toBe(true);
  });
});
