import type { ExclusionRules, IngestCandidate, IngestFilterResult } from "../types.js";

export const DEFAULT_EXCLUSION_RULES: ExclusionRules = {
  excludeApps: [
    "1Password",
    "com.agilebits",
    "Bitwarden",
    "Keychain Access",
    "com.apple.keychainaccess",
    "com.apple.Passwords",
    "LastPass",
    "Dashlane",
    "KeePass",
    "Proton Pass",
    "Authenticator",
    "Authy",
    "Banking",
    "Bank",
  ],
  excludeNotifications: {
    apps: ["1Password", "Bitwarden", "LastPass", "Dashlane", "Authenticator", "Authy", "Banking", "Bank"],
    keywords: [
      "OTP",
      "one-time code",
      "one-time password",
      "one-time passcode",
      "verification code",
      "security code",
      "authentication code",
      "login code",
      "sign-in code",
      "2FA",
      "passcode",
      "password reset",
      "인증번호",
      "認証コード",
      "验证码",
    ],
  },
};

const SHORT_ASCII_RULE = /^[a-z0-9]{1,4}$/;

/** The Finder and some apps keep "은행" in parts, and people type it as whole letters. */
const plain = (text: string) => text.normalize("NFC").toLowerCase();

/** What each rule looks for, because a long meeting is looked at line by line. Emptied when there are more than any list has. */
const wanted = new Map<string, { needle: string; word?: RegExp }>();
function wantedBy(rule: string) {
  let known = wanted.get(rule);
  if (known === undefined) {
    const needle = plain(rule.trim());
    // Short rules match whole words only: "otp" must not hit "footprint".
    known = { needle, ...(SHORT_ASCII_RULE.test(needle) && { word: new RegExp(`(?<!\\p{L})${needle}(?!\\p{L})`, "u") }) };
    if (wanted.size >= 1000) wanted.clear();
    wanted.set(rule, known);
  }
  return known;
}

function findRule(rules: readonly string[], values: readonly (string | undefined)[]): string | undefined {
  const haystacks = values.filter((v): v is string => Boolean(v)).map(plain);
  if (!haystacks.length) return undefined;
  return rules.find((rule) => {
    const { needle, word } = wantedBy(rule);
    if (!needle) return false; // An empty rule would otherwise match everything.
    return haystacks.some((h) => h.includes(needle) && (!word || word.test(h)));
  });
}

/**
 * The one check for password fields, shared by the preflight and the native writer. While the user wants no captures of them (`skip`),
 * only an explicit `false` lets a capture through: a missing or any other answer is not known, and counts as a password field.
 */
export function checkSecureField(secureFieldActive: unknown, skip: boolean): IngestFilterResult {
  return skip && secureFieldActive !== false ? { allowed: false, matchedRule: "secureField" } : { allowed: true };
}

/** Callers must run this BEFORE persisting or indexing the candidate. */
export function evaluateIngestFilter(candidate: IngestCandidate, rules: ExclusionRules): IngestFilterResult {
  const source = [candidate.appName, candidate.bundleId, candidate.site];
  const appRule = findRule(rules.excludeApps, source);
  if (appRule) return { allowed: false, matchedRule: `excludeApps:${appRule}` };

  // Without app metadata the window title is the only hint of where a capture came from.
  if (candidate.kind === "capture" && !candidate.appName && !candidate.bundleId) {
    const titleRule = findRule(rules.excludeApps, [candidate.title]);
    if (titleRule) return { allowed: false, matchedRule: `excludeApps:${titleRule}` };
  }

  if (candidate.kind === "notification") {
    const notificationApp = findRule(rules.excludeNotifications.apps, source);
    if (notificationApp) {
      return { allowed: false, matchedRule: `excludeNotifications.apps:${notificationApp}` };
    }
    const keyword = findRule(rules.excludeNotifications.keywords, [candidate.title, candidate.body]);
    if (keyword) return { allowed: false, matchedRule: `excludeNotifications.keywords:${keyword}` };
  }

  return { allowed: true };
}
