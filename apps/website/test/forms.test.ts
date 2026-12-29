import { describe, expect, it } from "vitest";
import { cleanReferrer, cleanSource, honeypotTripped, normalizeEmail, normalizePlatforms, readBody, str } from "../functions/_lib/forms";
import { preferredLang } from "../functions/_middleware";

const req = (referer?: string) => new Request("https://example.com/api/waitlist", { headers: referer ? { referer } : {} });

describe("email", () => {
  it("normalizes case and spaces", () => {
    expect(normalizeEmail("  Person@Example.COM ")).toBe("person@example.com");
  });
  it("rejects bad addresses", () => {
    for (const bad of ["", "plain", "a@b", "a@@b.com", "a b@c.com", "a@b..com", 42, null]) {
      expect(normalizeEmail(bad)).toBeNull();
    }
  });
  it("accepts plus tags and subdomains", () => {
    expect(normalizeEmail("a+news@mail.example.co.kr")).toBe("a+news@mail.example.co.kr");
  });
});

describe("platforms", () => {
  it("normalizes, deduplicates, and orders platforms canonically", () => {
    expect(normalizePlatforms(["Android", "macos", "windows", "macos"])).toBe("macos,windows,android");
    expect(normalizePlatforms("ios, linux, windows")).toBe("windows,linux,ios");
  });
  it("ignores unknown platforms and returns null when none are valid", () => {
    expect(normalizePlatforms(["bsd", "chromeos", 123 as unknown as string])).toBeNull();
    expect(normalizePlatforms([])).toBeNull();
    expect(normalizePlatforms(undefined)).toBeNull();
    expect(normalizePlatforms(["windows", "fake"])).toBe("windows");
  });
  it("collects repeated platform keys from urlencoded form bodies", async () => {
    const formReq = new Request("https://example.com/api/waitlist", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "email=a%40b.com&platforms=windows&platforms=android",
    });
    const parsed = await readBody(formReq);
    expect(parsed?.platforms).toEqual(["windows", "android"]);
    expect(normalizePlatforms(parsed?.platforms)).toBe("windows,android");
  });
});

describe("helpers", () => {
  it("detects the honeypot", () => {
    expect(honeypotTripped({})).toBe(false);
    expect(honeypotTripped({ website_url: "  " })).toBe(false);
    expect(honeypotTripped({ website_url: "http://spam" })).toBe(true);
  });
  it("strips control characters and limits length", () => {
    expect(str("a\u0000b\nc", 10)).toBe("ab\nc");
    expect(str("abcdef", 3)).toBe("abc");
  });
  it("keeps referrer origin and path only", () => {
    expect(cleanReferrer("https://news.example.org/post?email=x@y.z", req())).toBe("https://news.example.org/post");
    expect(cleanReferrer("javascript:alert(1)", req())).toBeNull();
    expect(cleanReferrer("", req("https://t.co/abc?q=1"))).toBe("https://t.co/abc");
  });
  it("cleans source tags", () => {
    expect(cleanSource("threads<script>")).toBe("threadsscript");
    expect(cleanSource("x-launch_1")).toBe("x-launch_1");
  });
});

describe("language", () => {
  it("prefers Korean when the browser ranks it first", () => {
    expect(preferredLang("ko-KR,ko;q=0.9,en;q=0.8")).toBe("ko");
  });
  it("falls back to English", () => {
    expect(preferredLang(null)).toBe("en");
    expect(preferredLang("en-US,en;q=0.9")).toBe("en");
    expect(preferredLang("ja,fr;q=0.8")).toBe("en");
    expect(preferredLang("en;q=0.9,ko;q=0.5")).toBe("en");
  });
});
