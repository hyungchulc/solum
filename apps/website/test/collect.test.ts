import { describe, expect, it } from "vitest";
import {
  FORBIDDEN_TELEMETRY_KEYS, TELEMETRY_CRASH_FIELDS, TELEMETRY_CRASH_KEYS, TELEMETRY_CRASH_OPTIONAL_KEYS,
  TELEMETRY_MAX_CRASH_COUNT, TELEMETRY_MAX_CRASHES, TELEMETRY_MAX_HISTORY, TELEMETRY_PAYLOAD_KEYS,
  TELEMETRY_SCHEMA, TELEMETRY_SCHEMA_VERSION, TELEMETRY_TERMS_VERSION,
} from "../../../packages/core/src/telemetry/schema";
import { dict, locales } from "../src/i18n";
import { DOC_PAGES, docPath, PAGE_PATHS } from "../src/sitePages";

// The public "What Solum collects" page must stay the page `packages/core/src/telemetry/schema.ts` describes.
// A field, crash field, never-sent item, forbidden name or version that changes in the schema without the page
// changing with it (or the page naming something the schema does not) fails here.

const guide = (locale: "en" | "ko") => dict(locale).docs.pages.collect;
const section = (locale: "en" | "ko", id: string) => guide(locale).sections.find((s) => s.id === id)!;

/** A field line is written `name (type) — description…` in both languages. */
function parseRow(item: string): { name: string; type: string } | null {
  const match = /^([A-Za-z]+) \(([a-z]+)\) — /.exec(item);
  return match ? { name: match[1]!, type: match[2]! } : null;
}

describe("What Solum collects matches the telemetry schema", () => {
  it("is a docs guide in the sitemap, and the privacy pages link to it", () => {
    expect(DOC_PAGES).toContain("collect");
    expect(PAGE_PATHS).toContain(docPath("collect"));
    for (const locale of locales) {
      const links = dict(locale).docs.pages.privacy.sections.flatMap((s) => s.links ?? []);
      expect(links.map(([, href]) => href)).toContain(docPath("collect"));
    }
  });

  it("lists exactly the top-level payload fields, with the schema's own English text", () => {
    expect(TELEMETRY_SCHEMA.fields.map((f) => f.name)).toEqual([...TELEMETRY_PAYLOAD_KEYS]);
    const expected = TELEMETRY_SCHEMA.fields.map((f) => `${f.name} (${f.type}) — ${f.description}`);
    expect(section("en", "fields").list).toEqual(expected);
    for (const locale of locales) {
      const rows = section(locale, "fields").list ?? [];
      expect(rows.map(parseRow)).toEqual(TELEMETRY_SCHEMA.fields.map((f) => ({ name: f.name, type: f.type })));
      expect(rows.map((row) => parseRow(row)?.name)).toEqual([...TELEMETRY_PAYLOAD_KEYS]);
    }
  });

  it("lists exactly the crash summary fields", () => {
    expect(TELEMETRY_SCHEMA.crashFields.map((f) => f.name)).toEqual([...TELEMETRY_CRASH_FIELDS]);
    expect([...TELEMETRY_CRASH_KEYS, ...TELEMETRY_CRASH_OPTIONAL_KEYS].sort()).toEqual([...TELEMETRY_CRASH_FIELDS].sort());
    const expected = TELEMETRY_SCHEMA.crashFields.map((f) => `${f.name} (${f.type}) — ${f.description}`);
    expect(section("en", "crashes").list).toEqual(expected);
    for (const locale of locales) {
      const rows = section(locale, "crashes").list ?? [];
      expect(rows.map(parseRow)).toEqual(TELEMETRY_SCHEMA.crashFields.map((f) => ({ name: f.name, type: f.type })));
    }
  });

  it("lists every never-sent item and every forbidden field name", () => {
    expect(section("en", "never").list).toEqual([...TELEMETRY_SCHEMA.neverSent]);
    expect(section("ko", "never").list).toHaveLength(TELEMETRY_SCHEMA.neverSent.length);
    for (const locale of locales) {
      for (const item of section(locale, "never").list ?? []) expect(item.trim()).not.toBe("");
      const code = section(locale, "forbidden").code;
      expect(code).toBeTruthy();
      const names = code!.text.replace(/\s+/g, " ").split(",").map((name) => name.trim()).filter(Boolean);
      expect(names).toEqual([...FORBIDDEN_TELEMETRY_KEYS]);
    }
  });

  it("states that this build sends no telemetry and keeps the schema's numbers on the page", () => {
    expect(TELEMETRY_SCHEMA.transport).toBe("none");
    expect(TELEMETRY_SCHEMA.sendsNothing).toBe(true);
    expect(section("en", "today").list).toEqual([
      `Schema version: ${TELEMETRY_SCHEMA_VERSION}`,
      `Terms (field list) version: ${TELEMETRY_TERMS_VERSION}`,
      `Transport: ${TELEMETRY_SCHEMA.transport} — this build sends no telemetry over the network.`,
      `Payload limit: at most ${TELEMETRY_MAX_CRASHES} crash summaries, each counting 1 to ${TELEMETRY_MAX_CRASH_COUNT} occurrences.`,
      `Local send history: at most ${TELEMETRY_MAX_HISTORY} payloads; it is empty in this build because no telemetry is sent.`,
    ]);
    for (const locale of locales) {
      const text = guide(locale).sections.flatMap((s) => [s.h, ...s.p, ...(s.list ?? []), s.code?.text ?? ""]).join("\n");
      expect(text).toContain('transport: "none"');
      expect(text).toContain("sendsNothing: true");
      expect(text).toContain("GET /api/telemetry");
      expect(text).toContain("POST /api/telemetry/install-id/reset");
      expect(text).toContain("X-Solum-Request: 1");
      expect(text).toContain("telemetry/");
    }
    const ko = section("ko", "today").list ?? [];
    expect(ko[0]).toContain(String(TELEMETRY_SCHEMA_VERSION));
    expect(ko[1]).toContain(String(TELEMETRY_TERMS_VERSION));
    expect(ko[2]).toContain(TELEMETRY_SCHEMA.transport);
    expect(ko[3]).toContain(String(TELEMETRY_MAX_CRASHES));
    expect(ko[3]).toContain(String(TELEMETRY_MAX_CRASH_COUNT));
    expect(ko[4]).toContain(String(TELEMETRY_MAX_HISTORY));
  });

  it("names telemetry only, and says the app has no place yet for the second yes", () => {
    for (const locale of locales) {
      const g = guide(locale);
      const text = [g.title, g.description, g.lead, ...g.sections.flatMap((s) => [s.h, ...s.p, ...(s.list ?? []), s.code?.text ?? ""])].join("\n");
      // Solum does send what is asked of a cloud model, calendars and messengers: the page never says the network as a
      // whole is unused, and it never claims the local daemon has no network code.
      expect(text).not.toMatch(/sends nothing over the network|네트워크로 아무것도 보내지|로컬 데몬 어디에도/);
      // The switch is never the yes by itself; only PUT /api/telemetry/consent records it today, and the place in the
      // app to give it is still to come.
      expect(text).toContain("PUT /api/telemetry/consent");
    }
  });
});
