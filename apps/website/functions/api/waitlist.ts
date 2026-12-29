import {
  cleanReferrer,
  cleanSource,
  countryOf,
  crossOrigin,
  honeypotTripped,
  json,
  localeOf,
  methodNotAllowed,
  normalizeEmail,
  normalizePlatforms,
  rateLimited,
  readBody,
  str,
  verifyTurnstile,
  type Env,
} from "../_lib/forms";
import { HERO_EXPERIMENT } from "../_lib/ab.config";
import { storedVariant } from "../_lib/ab";

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  if (crossOrigin(request)) return json({ ok: false, error: "cross_origin" }, 403);
  if (!env.DB) return json({ ok: false, error: "unavailable" }, 503);
  const body = await readBody(request);
  if (!body) return json({ ok: false, error: "bad_request" }, 400);

  // Bots that fill the hidden field get the same answer as a success, and nothing is stored.
  if (honeypotTripped(body)) return json({ ok: true, status: "joined" });

  const email = normalizeEmail(body.email);
  if (!email) return json({ ok: false, error: "invalid_email" }, 400);

  const platforms = normalizePlatforms(body.platforms);

  if (await rateLimited(env, request, "waitlist")) {
    return json({ ok: false, error: "rate_limited" }, 429, { "retry-after": "600" });
  }

  const turnstile = await verifyTurnstile(env, request, body.turnstileToken ?? body["cf-turnstile-response"], "waitlist");
  if (turnstile === "unconfigured") return json({ ok: false, error: "unavailable" }, 503);
  if (turnstile !== "ok") return json({ ok: false, error: "verification_failed" }, 403);

  // The variant comes from the visitor's own assignment cookie, never from the form body.
  const stored = storedVariant(request.headers.get("cookie"), HERO_EXPERIMENT);
  // A ?v= preview is not an organic conversion, even when it shows the same
  // variant as the stored cookie; the page marks it and we store no variant.
  const preview = body.abPreview === true || body.abPreview === "1" || body.abPreview === "true";
  // Otherwise the page reports what it displayed; attribute only when it matches
  // the stored assignment.
  const shown = str(body.abShown, 80);
  const abVariant =
    !preview && stored !== null && (shown === "" || shown === `${HERO_EXPERIMENT.id}.${stored}`) ? stored : null;

  const result = await env.DB.prepare(
    `INSERT INTO waitlist (email, locale, referrer, source, country, platforms, ab_experiment, ab_variant) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
     ON CONFLICT(email) DO NOTHING`,
  )
    .bind(
      email,
      localeOf(body.locale),
      cleanReferrer(body.referrer, request),
      cleanSource(body.source),
      countryOf(request),
      platforms,
      abVariant ? HERO_EXPERIMENT.id : null,
      abVariant,
    )
    .run();

  const inserted = (result.meta?.changes ?? 0) > 0;
  return json({ ok: true, status: inserted ? "joined" : "already" });
};

export const onRequest: PagesFunction<Env> = async () => methodNotAllowed();
