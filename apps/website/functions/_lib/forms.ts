// Shared handling for the waitlist and company contact forms.
//
// Order of checks: method and size, honeypot, field validation, rate limit,
// Turnstile. Nothing is stored unless every check passes.

export interface Env {
  DB: D1Database;
  TURNSTILE_SECRET?: string;
  RATE_LIMIT_SALT?: string;
  TURNSTILE_HOSTNAMES?: string;
}

export type Locale = "en" | "ko";

export const PLATFORMS = ["macos", "windows", "linux", "ios", "android"] as const;
export type Platform = (typeof PLATFORMS)[number];
const PLATFORM_SET = new Set<string>(PLATFORMS);

const MAX_BODY_BYTES = 16 * 1024;
const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export const LIMITS = {
  waitlist: { max: 5, windowSeconds: 600 },
  contact: { max: 3, windowSeconds: 600 },
} as const;

export function json(body: Record<string, unknown>, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    },
  });
}

/** Reads at most `maxBytes` UTF-8 bytes of the request body; null when it is larger. */
async function readLimitedBytes(request: Request, maxBytes: number): Promise<Uint8Array | null> {
  const body = request.body;
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const lengthHeader = request.headers.get("content-length");
  if (lengthHeader !== null && lengthHeader.trim() !== "") {
    const length = Number(lengthHeader);
    if (!Number.isFinite(length) || length > MAX_BODY_BYTES) return null;
  }
  const type = (request.headers.get("content-type") || "").toLowerCase();
  const isJson = type.includes("application/json");
  const isUrlEncoded = type.includes("application/x-www-form-urlencoded");
  const isMultipart = type.includes("multipart/form-data");
  if (!isJson && !isUrlEncoded && !isMultipart) return null;
  // Count actual UTF-8 bytes from the stream, so a missing Content-Length or
  // multi-byte text cannot get past the limit advertised for this body.
  const bytes = await readLimitedBytes(request, MAX_BODY_BYTES);
  if (bytes === null) return null;
  try {
    if (isJson) {
      const text = new TextDecoder("utf-8").decode(bytes);
      const parsed = JSON.parse(text);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
    }
    let form: FormData;
    if (isUrlEncoded) {
      form = new FormData();
      const params = new URLSearchParams(new TextDecoder("utf-8").decode(bytes));
      params.forEach((value, key) => form.append(key, value));
    } else {
      const contentType = request.headers.get("content-type") || "";
      const bounded = new Request(request.url, { method: "POST", headers: { "content-type": contentType }, body: bytes });
      form = await bounded.formData();
    }
    const out: Record<string, unknown> = {};
    form.forEach((value, key) => {
      if (typeof value !== "string") return;
      if (key === "platforms") {
        const prev = Array.isArray(out[key]) ? (out[key] as string[]) : [];
        prev.push(value);
        out[key] = prev;
      } else {
        out[key] = value;
      }
    });
    return out;
  } catch {
    return null;
  }
}

/**
 * True when a browser says the request came from another site. Form-urlencoded
 * posts skip CORS preflight, so only the browser's own Origin/Sec-Fetch-Site
 * headers tell them apart from a request made by this site.
 */
export function crossOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin !== null) {
    if (origin === "null") return true;
    try {
      const from = new URL(origin);
      const self = new URL(request.url);
      if (from.protocol !== self.protocol || from.host !== self.host) return true;
    } catch {
      return true;
    }
  }
  const site = request.headers.get("sec-fetch-site");
  if (site !== null) {
    const value = site.trim().toLowerCase();
    if (value !== "same-origin" && value !== "none") return true;
  }
  return false;
}

export function str(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  // Drop control characters except newlines and tabs, then trim.
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim().slice(0, max);
}

const EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export function normalizeEmail(value: unknown): string | null {
  const email = str(value, 320).toLowerCase();
  if (!email || email.length > 254 || !EMAIL_RE.test(email) || email.includes("..")) return null;
  return email;
}

export function normalizePlatforms(value: unknown): string | null {
  const raw: string[] = Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string")
    : typeof value === "string"
      ? value.split(",")
      : [];
  const chosen = new Set<string>();
  for (const item of raw) {
    const clean = str(item, 20).toLowerCase();
    if (PLATFORM_SET.has(clean)) chosen.add(clean);
  }
  const ordered = PLATFORMS.filter((p) => chosen.has(p));
  return ordered.length ? ordered.join(",") : null;
}

export function localeOf(value: unknown): Locale {
  return value === "ko" ? "ko" : "en";
}

export function cleanReferrer(value: unknown, request: Request): string | null {
  const raw = str(value, 500) || str(request.headers.get("referer"), 500);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    // Keep origin and path only; query strings can carry personal data.
    return (url.origin + url.pathname).slice(0, 300);
  } catch {
    return null;
  }
}

export function cleanSource(value: unknown): string | null {
  const source = str(value, 80).replace(/[^\p{L}\p{N} ._\-:/]/gu, "");
  return source || null;
}

export function countryOf(request: Request): string | null {
  const country = (request as Request & { cf?: { country?: string } }).cf?.country;
  return country && /^[A-Z0-9]{2}$/.test(country) ? country : null;
}

/** True when the hidden honeypot field was filled in, which only bots do. */
export function honeypotTripped(body: Record<string, unknown>): boolean {
  const value = body["website_url"];
  return typeof value === "string" && value.trim() !== "";
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function rateLimited(
  env: Env,
  request: Request,
  form: keyof typeof LIMITS,
  now = Date.now(),
): Promise<boolean> {
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const salt = env.RATE_LIMIT_SALT || env.TURNSTILE_SECRET || "solum-website";
  const key = `${form}:${await sha256Hex(`${salt}:${ip}`)}`;
  const { max, windowSeconds } = LIMITS[form];
  const nowSec = Math.floor(now / 1000);
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN ?2 - window_start >= ?3 THEN 1 ELSE count + 1 END,
       window_start = CASE WHEN ?2 - window_start >= ?3 THEN ?2 ELSE window_start END
     RETURNING count`,
  )
    .bind(key, nowSec, windowSeconds)
    .first<{ count: number }>();
  // Opportunistic cleanup, about one request in twenty.
  if (Math.random() < 0.05) {
    await env.DB.prepare(`DELETE FROM rate_limits WHERE window_start < ?1`).bind(nowSec - 86400).run();
  }
  return (row?.count ?? 1) > max;
}

export type TurnstileResult = "ok" | "failed" | "unconfigured";

export async function verifyTurnstile(
  env: Env,
  request: Request,
  token: unknown,
  expectedAction: string,
): Promise<TurnstileResult> {
  if (!env.TURNSTILE_SECRET) return "unconfigured";
  if (typeof token !== "string" || token.length === 0 || token.length > 2048) return "failed";
  const form = new FormData();
  form.append("secret", env.TURNSTILE_SECRET);
  form.append("response", token);
  const ip = request.headers.get("cf-connecting-ip");
  if (ip) form.append("remoteip", ip);
  let result: { success?: boolean; action?: string; hostname?: string } | null;
  try {
    const response = await fetch(SITEVERIFY_URL, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return "failed";
    result = (await response.json()) as { success?: boolean; action?: string; hostname?: string } | null;
  } catch {
    return "failed";
  }
  // siteverify sends a JSON boolean. A string such as "false" is truthy in
  // JavaScript, so only the literal true is accepted.
  if (!result || typeof result !== "object" || result.success !== true) return "failed";
  // A real widget echoes the action we set; a reply without it proves nothing.
  if (typeof result.action !== "string" || result.action !== expectedAction) return "failed";
  // The hostname is always checked: the configured allowlist when set, and
  // otherwise the host this request was served on. No usable host means fail.
  let allowed = (env.TURNSTILE_HOSTNAMES || "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  if (allowed.length === 0) {
    let host = "";
    try {
      host = new URL(request.url).hostname.toLowerCase();
    } catch {
      host = "";
    }
    if (!host) return "failed";
    allowed = [host];
  }
  if (typeof result.hostname !== "string" || !allowed.includes(result.hostname.trim().toLowerCase())) return "failed";
  return "ok";
}

export function methodNotAllowed(): Response {
  return json({ ok: false, error: "method_not_allowed" }, 405, { allow: "POST" });
}
