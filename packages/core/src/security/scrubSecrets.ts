/**
 * Credential-shaped strings that can land in captured screen text (OCR), replaced before that text is stored or indexed.
 *
 * This is a deterministic safety net, not a proof that no secret is there: a password typed into a plain field, a secret in a
 * picture, or one written in an unusual way is not recognised. It never touches text of records the user writes.
 */

const REDACTED = "[redacted]";

/** A PEM private key block, bounded so a lost footer cannot make the matcher run over the rest of the text. */
const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]{0,20000}?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const SLACK_WEBHOOK = /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]{20,}/g;
/** Tokens with a recognisable prefix or shape: OpenAI/Anthropic `sk-`, Stripe `sk_live_`, GitHub, Slack, AWS, Google, JWT. */
const PREFIXED_TOKEN = /\b(?:sk-[A-Za-z0-9_-]{16,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|ya29\.[0-9A-Za-z_-]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g;
/** `https://user:password@host` and the like. */
const URL_PASSWORD = /\b([a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)([^/\s@]{1,256})(@)/gi;
/** `Bearer <token>` and `Basic <base64>` headers. */
const AUTH_SCHEME = /\b(Bearer|Basic)\s+([A-Za-z0-9._~+/=-]{8,})/gi;
/** `?token=…`, `&api_key=…` in an address. */
const QUERY_SECRET = /([?&](?:access[_-]?token|refresh[_-]?token|id[_-]?token|token|secret|password|passwd|pwd|api[_-]?key|apikey|client[_-]?secret|auth|signature|sig)=)[^&#\s]{4,}/gi;
/** `password: …`, `"api_key": "…"`, `token=…` in config or JSON text. A quoted value may hold spaces and escaped quotes. */
const ASSIGNMENT_SECRET = /\b(password|passwd|pwd|secret|client[_-]?secret|api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|auth[_-]?token)\b(["']?)(\s*[:=]\s*)(?:(["'])((?:\\.|[^"'\r\n]){1,1024})\4|([^\s"'&,;]{6,}))/gi;

/** A value that looks like a value rather than an ordinary word. */
const looksSecret = (value: string) => value.length >= 12 || /[0-9_\-+/=.!@#$%^&*?]/.test(value);

/** Replaces credential-shaped strings in captured text with `[redacted]`. Text without a match is returned as it is. */
export function scrubSecrets(text: string): string {
  if (!text) return text;
  let out = text.replace(PRIVATE_KEY, "[redacted private key]");
  out = out.replace(SLACK_WEBHOOK, REDACTED);
  out = out.replace(PREFIXED_TOKEN, REDACTED);
  out = out.replace(URL_PASSWORD, `$1${REDACTED}$3`);
  out = out.replace(AUTH_SCHEME, `$1 ${REDACTED}`);
  out = out.replace(QUERY_SECRET, `$1${REDACTED}`);
  out = out.replace(ASSIGNMENT_SECRET, (whole, key: string, closing: string, sep: string, quote: string | undefined, _quoted: string | undefined, plain: string | undefined) => {
    if (quote !== undefined) return `${key}${closing}${sep}${quote}${REDACTED}${quote}`;
    return plain !== undefined && looksSecret(plain) ? `${key}${closing}${sep}${REDACTED}` : whole;
  });
  return out;
}

/** A capture's address when it carries no credential-shaped part; otherwise nothing, since a redacted link would no longer work. */
export function cleanCaptureUrl(url: string | undefined): string | undefined {
  return url !== undefined && scrubSecrets(url) === url ? url : undefined;
}
