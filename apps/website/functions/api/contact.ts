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
  rateLimited,
  readBody,
  str,
  verifyTurnstile,
  type Env,
} from "../_lib/forms";

// Must match the team size choices offered by the form (src/i18n/*.ts).
const TEAM_SIZES = new Set(["1-10", "11-50", "51-200", "201-1000", "1000+"]);

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  if (crossOrigin(request)) return json({ ok: false, error: "cross_origin" }, 403);
  if (!env.DB) return json({ ok: false, error: "unavailable" }, 503);
  const body = await readBody(request);
  if (!body) return json({ ok: false, error: "bad_request" }, 400);

  if (honeypotTripped(body)) return json({ ok: true, status: "received" });

  const company = str(body.company, 200);
  const contactName = str(body.name ?? body.contact_name, 120);
  const email = normalizeEmail(body.email);
  const teamSizeRaw = str(body.teamSize ?? body.team_size, 20);
  const teamSize = TEAM_SIZES.has(teamSizeRaw) ? teamSizeRaw : null;
  const message = str(body.message, 4000);

  const fields: string[] = [];
  if (!company) fields.push("company");
  if (!contactName) fields.push("name");
  if (!email) fields.push("email");
  if (message.length < 10) fields.push("message");
  if (fields.length) return json({ ok: false, error: "invalid_fields", fields }, 400);

  if (await rateLimited(env, request, "contact")) {
    return json({ ok: false, error: "rate_limited" }, 429, { "retry-after": "600" });
  }

  const turnstile = await verifyTurnstile(env, request, body.turnstileToken ?? body["cf-turnstile-response"], "contact");
  if (turnstile === "unconfigured") return json({ ok: false, error: "unavailable" }, 503);
  if (turnstile !== "ok") return json({ ok: false, error: "verification_failed" }, 403);

  await env.DB.prepare(
    `INSERT INTO inquiries (company, contact_name, email, team_size, message, locale, referrer, source, country)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
  )
    .bind(
      company,
      contactName,
      email,
      teamSize,
      message,
      localeOf(body.locale),
      cleanReferrer(body.referrer, request),
      cleanSource(body.source),
      countryOf(request),
    )
    .run();

  return json({ ok: true, status: "received" });
};

export const onRequest: PagesFunction<Env> = async () => methodNotAllowed();
