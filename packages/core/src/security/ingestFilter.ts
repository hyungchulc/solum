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

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/** Rejects bad shapes, because rules that fail to load later would silently stop filtering. */
export function cleanExclusionRules(value: unknown): ExclusionRules {
  const rules = value as ExclusionRules | null | undefined;
  if (
    !isStringArray(rules?.excludeApps) ||
    !isStringArray(rules.excludeNotifications?.apps) ||
    !isStringArray(rules.excludeNotifications.keywords)
  ) {
    throw new TypeError("must hold lists of strings");
  }
  const clean = (list: string[]) => [...new Set(list.map((item) => item.trim()).filter(Boolean))];
  return {
    excludeApps: clean(rules.excludeApps),
    excludeNotifications: {
      apps: clean(rules.excludeNotifications.apps),
      keywords: clean(rules.excludeNotifications.keywords),
    },
  };
}

const SHORT_ASCII_RULE = /^[a-z0-9]{1,4}$/;

function findRule(rules: readonly string[], values: readonly (string | undefined)[]): string | undefined {
  const haystacks = values.filter((v): v is string => Boolean(v)).map((v) => v.toLowerCase());
  return rules.find((rule) => {
    const needle = rule.trim().toLowerCase();
    if (!needle) return false; // An empty rule would otherwise match everything.
    if (SHORT_ASCII_RULE.test(needle)) {
      // Short rules match whole words only: "otp" must not hit "footprint".
      const word = new RegExp(`(?<!\\p{L})${needle}(?!\\p{L})`, "u");
      return haystacks.some((h) => word.test(h));
    }
    return haystacks.some((h) => h.includes(needle));
  });
}

/** Callers must run this BEFORE persisting or indexing the candidate. */
export function evaluateIngestFilter(candidate: IngestCandidate, rules: ExclusionRules): IngestFilterResult {
  const source = [candidate.appName, candidate.bundleId];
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
