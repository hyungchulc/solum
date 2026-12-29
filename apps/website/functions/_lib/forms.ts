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

export async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const length = Number(request.headers.get("content-length") || "0");
  if (length > MAX_BODY_BYTES) return null;
  const type = (request.headers.get("content-type") || "").toLowerCase();
  try {
    if (type.includes("application/json")) {
      const text = await request.text();
      if (text.length > MAX_BODY_BYTES) return null;
      const parsed = JSON.parse(text);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
    }
    if (type.includes("application/x-www-form-urlencoded") || type.includes("multipart/form-data")) {
      const form = await request.formData();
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
    }
  } catch {
    return null;
  }
  return null;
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
  let result: { success?: boolean; action?: string; hostname?: string };
  try {
    const response = await fetch(SITEVERIFY_URL, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return "failed";
    result = await response.json();
  } catch {
    return "failed";
  }
  if (!result.success) return "failed";
  // Test keys answer without an action; real widgets echo the action we set.
  if (result.action && result.action !== expectedAction) return "failed";
  const allowed = (env.TURNSTILE_HOSTNAMES || "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  if (allowed.length && result.hostname && !allowed.includes(result.hostname.toLowerCase())) return "failed";
  return "ok";
}

export function methodNotAllowed(): Response {
  return json({ ok: false, error: "method_not_allowed" }, 405, { allow: "POST" });
}
