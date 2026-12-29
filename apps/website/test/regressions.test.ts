import { afterEach, describe, expect, it, vi } from "vitest";
import { crossOrigin, readBody, verifyTurnstile } from "../functions/_lib/forms";
import { onRequestPost as contactPost } from "../functions/api/contact";
import { onRequestPost as waitlistPost } from "../functions/api/waitlist";
import { onRequest as middleware } from "../functions/_middleware";

function streamRequest(contentType: string, text: string, headers: Record<string, string> = {}): Request {
  const bytes = new TextEncoder().encode(text);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  return new Request("https://solum.sh/api/contact", {
    method: "POST",
    headers: { "content-type": contentType, ...headers },
    body: stream,
    duplex: "half",
  } as RequestInit);
}

function mockDb() {
  const statements: { sql: string; args: unknown[] }[] = [];
  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async first() {
              return { count: 1 };
            },
            async run() {
              statements.push({ sql, args });
              return { meta: { changes: 1 } };
            },
          };
        },
      };
    },
  } as unknown as D1Database;
  const inserts = (table: string) => statements.filter((s) => s.sql.includes(`INSERT INTO ${table}`));
  return { db, statements, inserts };
}

function stubSiteverify(body: unknown) {
  const mock = vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", mock);
  return mock;
}

const ENV_BASE = { TURNSTILE_SECRET: "secret", TURNSTILE_HOSTNAMES: "solum.sh,www.solum.sh" };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("readBody byte limit", () => {
  it("rejects a JSON body over 16 KiB in UTF-8 bytes even without Content-Length", async () => {
    const text = JSON.stringify({ message: "가".repeat(6000) });
    expect(new TextEncoder().encode(text).byteLength).toBeGreaterThan(16384);
    const request = streamRequest("application/json", text);
    expect(request.headers.get("content-length")).toBeNull();
    expect(await readBody(request)).toBeNull();
  });

  it("accepts a multi-byte JSON body that fits in 16 KiB of bytes", async () => {
    const message = "가".repeat(5400);
    const request = streamRequest("application/json", JSON.stringify({ message }));
    const parsed = await readBody(request);
    expect((parsed?.message as string).length).toBe(5400);
  });

  it("rejects a form-urlencoded body over 16 KiB even without Content-Length", async () => {
    const text = "email=a%40b.com&platforms=windows&pad=" + "x".repeat(20480);
    const request = streamRequest("application/x-www-form-urlencoded", text);
    expect(request.headers.get("content-length")).toBeNull();
    expect(await readBody(request)).toBeNull();
  });

  it("counts bytes, not characters, for a multi-byte form body", async () => {
    const text = "email=a%40b.com&message=" + "가".repeat(5500);
    expect(new TextEncoder().encode(text).byteLength).toBeGreaterThan(16384);
    const request = streamRequest("application/x-www-form-urlencoded", text);
    expect(await readBody(request)).toBeNull();
  });

  it("rejects a stream that is over the limit even when Content-Length understates it", async () => {
    const text = "email=a%40b.com&pad=" + "x".repeat(20000);
    const request = streamRequest("application/x-www-form-urlencoded", text, { "content-length": "100" });
    expect(await readBody(request)).toBeNull();
  });
});

describe("cross-origin rejection", () => {
  it("detects another site from Origin or Sec-Fetch-Site", () => {
    const make = (headers: Record<string, string>) =>
      new Request("https://solum.sh/api/contact", { method: "POST", headers, body: "a=1" });
    expect(crossOrigin(make({ origin: "https://solum.sh" }))).toBe(false);
    expect(crossOrigin(make({ origin: "https://evil.example" }))).toBe(true);
    expect(crossOrigin(make({ origin: "http://solum.sh" }))).toBe(true);
    expect(crossOrigin(make({ origin: "null" }))).toBe(true);
    expect(crossOrigin(make({ "sec-fetch-site": "cross-site" }))).toBe(true);
    expect(crossOrigin(make({ "sec-fetch-site": "same-site" }))).toBe(true);
    expect(crossOrigin(make({ "sec-fetch-site": "same-origin" }))).toBe(false);
    expect(crossOrigin(make({ "sec-fetch-site": "none" }))).toBe(false);
    expect(crossOrigin(make({}))).toBe(false);
  });

  it("rejects a cross-origin form-urlencoded POST /api/contact before verifying or storing", async () => {
    const { db, inserts } = mockDb();
    const fetchMock = stubSiteverify({ success: true, action: "contact", hostname: "solum.sh" });
    const form = new URLSearchParams({
      company: "Acme",
      name: "Kim",
      email: "kim@acme.example",
      teamSize: "11-50",
      message: "We would like to talk about a team license.",
      turnstileToken: "token",
    });
    const request = new Request("https://solum.sh/api/contact", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://evil.example" },
      body: form.toString(),
    });
    const response = await contactPost({ request, env: { DB: db, ...ENV_BASE } } as never);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ ok: false, error: "cross_origin" });
    expect(inserts("inquiries")).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("still accepts a same-origin form-urlencoded POST /api/contact", async () => {
    const { db, inserts } = mockDb();
    stubSiteverify({ success: true, action: "contact", hostname: "solum.sh" });
    const form = new URLSearchParams({
      company: "Acme",
      name: "Kim",
      email: "kim@acme.example",
      teamSize: "11-50",
      message: "We would like to talk about a team license.",
      turnstileToken: "token",
    });
    const request = new Request("https://solum.sh/api/contact", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://solum.sh" },
      body: form.toString(),
    });
    const response = await contactPost({ request, env: { DB: db, ...ENV_BASE } } as never);
    expect(response.status).toBe(200);
    expect(inserts("inquiries")).toHaveLength(1);
    expect(inserts("inquiries")[0].args[3]).toBe("11-50");
  });
});

describe("Turnstile siteverify claims", () => {
  const request = () =>
    new Request("https://solum.sh/api/contact", { method: "POST", headers: { "cf-connecting-ip": "203.0.113.5" } });

  it("accepts a reply with the expected action and an allowed hostname", async () => {
    stubSiteverify({ success: true, action: "contact", hostname: "solum.sh" });
    expect(await verifyTurnstile({ ...ENV_BASE } as never, request(), "token", "contact")).toBe("ok");
  });

  it("rejects a reply missing action even when hostname is present", async () => {
    stubSiteverify({ success: true, hostname: "solum.sh" });
    expect(await verifyTurnstile({ ...ENV_BASE } as never, request(), "token", "contact")).toBe("failed");
  });

  it("rejects a reply missing hostname when hostnames are configured", async () => {
    stubSiteverify({ success: true, action: "contact" });
    expect(await verifyTurnstile({ ...ENV_BASE } as never, request(), "token", "contact")).toBe("failed");
  });

  it("rejects a bare success reply with neither action nor hostname", async () => {
    stubSiteverify({ success: true });
    expect(await verifyTurnstile({ ...ENV_BASE } as never, request(), "token", "contact")).toBe("failed");
  });

  it("rejects a wrong action or a hostname outside the list", async () => {
    stubSiteverify({ success: true, action: "waitlist", hostname: "solum.sh" });
    expect(await verifyTurnstile({ ...ENV_BASE } as never, request(), "token", "contact")).toBe("failed");
    stubSiteverify({ success: true, action: "contact", hostname: "evil.example" });
    expect(await verifyTurnstile({ ...ENV_BASE } as never, request(), "token", "contact")).toBe("failed");
  });

  it("accepts only the JSON boolean true for success, not a truthy string or number", async () => {
    for (const success of ["false", "true", 1, "1", {}, null]) {
      stubSiteverify({ success, action: "contact", hostname: "solum.sh" });
      expect(await verifyTurnstile({ ...ENV_BASE } as never, request(), "token", "contact")).toBe("failed");
    }
  });

  it("matches hostname against the request host when TURNSTILE_HOSTNAMES is unset", async () => {
    const env = { TURNSTILE_SECRET: "secret" } as never;
    stubSiteverify({ success: true, action: "contact", hostname: "solum.sh" });
    expect(await verifyTurnstile(env, request(), "token", "contact")).toBe("ok");

    stubSiteverify({ success: true, action: "contact", hostname: "evil.example" });
    expect(await verifyTurnstile(env, request(), "token", "contact")).toBe("failed");

    stubSiteverify({ success: true, action: "contact" });
    expect(await verifyTurnstile(env, request(), "token", "contact")).toBe("failed");
  });

  it("fails closed when the hostname is unset and the request host cannot be derived", async () => {
    stubSiteverify({ success: true, action: "contact", hostname: "solum.sh" });
    const noHost = { url: "not a url", headers: new Headers() } as unknown as Request;
    expect(await verifyTurnstile({ TURNSTILE_SECRET: "secret" } as never, noHost, "token", "contact")).toBe("failed");
  });
});

describe("company form team size", () => {
  const sizes = ["1-10", "11-50", "51-200", "201-1000", "1000+"];

  it("stores every team size the form offers", async () => {
    for (const teamSize of sizes) {
      const { db, inserts } = mockDb();
      stubSiteverify({ success: true, action: "contact", hostname: "solum.sh" });
      const request = new Request("https://solum.sh/api/contact", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://solum.sh" },
        body: JSON.stringify({
          company: "Acme",
          name: "Kim",
          email: "kim@acme.example",
          teamSize,
          message: "We would like to talk about a team license.",
          turnstileToken: "token",
        }),
      });
      const response = await contactPost({ request, env: { DB: db, ...ENV_BASE } } as never);
      expect(response.status).toBe(200);
      expect(inserts("inquiries")).toHaveLength(1);
      expect(inserts("inquiries")[0].args[3]).toBe(teamSize);
    }
  });

  it("rejects a malformed contact body that misses Turnstile claims with 403 and stores nothing", async () => {
    const { db, inserts } = mockDb();
    stubSiteverify({ success: true });
    const request = new Request("https://solum.sh/api/contact", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://solum.sh" },
      body: JSON.stringify({
        company: "Acme",
        name: "Kim",
        email: "kim@acme.example",
        teamSize: "1-10",
        message: "We would like to talk about a team license.",
        turnstileToken: "token",
      }),
    });
    const response = await contactPost({ request, env: { DB: db, ...ENV_BASE } } as never);
    expect(response.status).toBe(403);
    expect(inserts("inquiries")).toHaveLength(0);
  });
});

describe("waitlist variant attribution", () => {
  const post = async (cookie: string | null, abShown: string | undefined, abPreview?: boolean) => {
    const { db, inserts } = mockDb();
    stubSiteverify({ success: true, action: "waitlist", hostname: "solum.sh" });
    const headers: Record<string, string> = { "content-type": "application/json", origin: "https://solum.sh" };
    if (cookie) headers.cookie = cookie;
    const payload: Record<string, unknown> = { email: "new@example.com", platforms: ["macos"], turnstileToken: "token" };
    if (abShown !== undefined) payload.abShown = abShown;
    if (abPreview !== undefined) payload.abPreview = abPreview;
    const request = new Request("https://solum.sh/api/waitlist", { method: "POST", headers, body: JSON.stringify(payload) });
    const response = await waitlistPost({ request, env: { DB: db, ...ENV_BASE } } as never);
    expect(response.status).toBe(200);
    expect(inserts("waitlist")).toHaveLength(1);
    const args = inserts("waitlist")[0].args;
    return { experiment: args[6], variant: args[7] };
  };

  it("attributes a sign-up to the stored assignment when the page showed it", async () => {
    expect(await post("solum_ab=hero.a", "hero.a")).toEqual({ experiment: "hero", variant: "a" });
  });

  it("does not attribute a preview that showed another variant than the stored one", async () => {
    expect(await post("solum_ab=hero.a", "hero.b")).toEqual({ experiment: null, variant: null });
  });

  it("does not attribute a preview without a stored assignment", async () => {
    expect(await post(null, "hero.b")).toEqual({ experiment: null, variant: null });
  });

  it("falls back to the stored assignment when the client sends no shown variant", async () => {
    expect(await post("solum_ab=hero.b", undefined)).toEqual({ experiment: "hero", variant: "b" });
  });

  it("does not attribute a preview even when it shows the same variant as the cookie", async () => {
    expect(await post("solum_ab=hero.a", "hero.a", true)).toEqual({ experiment: null, variant: null });
  });

  it("still attributes an organic sign-up that reports preview false", async () => {
    expect(await post("solum_ab=hero.a", "hero.a", false)).toEqual({ experiment: "hero", variant: "a" });
  });
});

class FakeHTMLRewriter {
  static last: FakeHTMLRewriter | null = null;
  handlers: { selector: string; handler: { element(el: Record<string, unknown>): void } }[] = [];
  htmlAttrs: Record<string, string> = {};
  constructor() {
    FakeHTMLRewriter.last = this;
  }
  on(selector: string, handler: { element(el: Record<string, unknown>): void }) {
    this.handlers.push({ selector, handler });
    return this;
  }
  transform(response: Response) {
    const el = {
      setAttribute: (name: string, value: string) => {
        this.htmlAttrs[name] = value;
      },
      setInnerContent: () => {},
    };
    for (const h of this.handlers) if (h.selector === "html") h.handler.element(el);
    return response;
  }
}

describe("A/B middleware", () => {
  const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Safari/605.1.15";
  const page = async (url: string, cookie?: string) => {
    const { db, statements } = mockDb();
    const next = vi.fn(async () => new Response("<html></html>", { status: 200, headers: { "content-type": "text/html" } }));
    const headers: Record<string, string> = { "accept-language": "en", "user-agent": UA };
    if (cookie) headers.cookie = cookie;
    const request = new Request(url, { method: "GET", headers });
    const context = { request, env: { DB: db }, next, waitUntil: vi.fn() } as never;
    vi.stubGlobal("HTMLRewriter", FakeHTMLRewriter);
    const response = await middleware(context);
    return { response, statements, attrs: FakeHTMLRewriter.last?.htmlAttrs ?? {} };
  };

  it("marks a same-variant ?v= preview in the page attributes without counting or storing it", async () => {
    const { response, statements, attrs } = await page("https://solum.sh/?v=a", "solum_ab=hero.a");
    expect(attrs).toEqual({ "data-ab": "hero.a", "data-ab-preview": "1" });
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(statements).toHaveLength(0);
  });

  it("marks an organic visit with preview 0 and counts a new assignment", async () => {
    const { response, statements, attrs } = await page("https://solum.sh/", "solum_ab=hero.b");
    expect(attrs).toEqual({ "data-ab": "hero.b", "data-ab-preview": "0" });
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(statements).toHaveLength(0);

    const fresh = await page("https://solum.sh/");
    expect(fresh.attrs["data-ab-preview"]).toBe("0");
    expect(fresh.attrs["data-ab"]).toMatch(/^hero\.[ab]$/);
    expect(fresh.response.headers.get("set-cookie")).toContain("solum_ab=hero.");
    expect(fresh.statements.some((s) => s.sql.includes("INSERT INTO ab_exposures"))).toBe(true);
  });

  it("does not assign a variant, set the cookie, or count an exposure on HEAD", async () => {
    const { db, statements } = mockDb();
    const next = vi.fn(async () => new Response("<html></html>", { status: 200, headers: { "content-type": "text/html" } }));
    const request = new Request("https://solum.sh/", {
      method: "HEAD",
      headers: { "accept-language": "en", "user-agent": "Mozilla/5.0 (Macintosh) Safari/605.1.15" },
    });
    const context = { request, env: { DB: db }, next, waitUntil: vi.fn() } as never;
    const response = await middleware(context);
    expect(next).toHaveBeenCalledTimes(1);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(statements).toHaveLength(0);
  });
});

describe("waitlist cross-origin rejection", () => {
  it("rejects a cross-origin POST /api/waitlist", async () => {
    const { db, inserts } = mockDb();
    const fetchMock = stubSiteverify({ success: true, action: "waitlist", hostname: "solum.sh" });
    const request = new Request("https://solum.sh/api/waitlist", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://evil.example" },
      body: "email=a%40b.com&platforms=macos",
    });
    const response = await waitlistPost({ request, env: { DB: db, ...ENV_BASE } } as never);
    expect(response.status).toBe(403);
    expect(inserts("waitlist")).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
