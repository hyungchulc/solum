import { describe, expect, it } from "vitest";
import { cleanCaptureUrl, scrubSecrets } from "./scrubSecrets.js";

describe("scrubSecrets", () => {
  it("takes out authorization headers and prefixed tokens", () => {
    const text = [
      "Authorization: Bearer syntheticBearerToken0123456789",
      "Basic c3ludGhldGljOnN5bnRoZXRpYw==",
      "key sk-synthetic0123456789ABCDEF used",
      "stripe sk_live_synthetic0123456789",
      "github ghp_synthetic0123456789ABCDEF",
      "slack xoxb-synthetic-0123456789",
      "aws AKIASYNTHETICEXAMPLE",
      "google AIzaSynThEtIc0123456789ABCDEFGHIJKLMNOP",
      "jwt eyJsyntheticHeader.eyJsyntheticPayload.syntheticSignature0123",
    ].join("\n");
    const out = scrubSecrets(text);
    for (const part of ["syntheticBearerToken", "c3ludGhldGlj", "sk-synthetic", "sk_live_synthetic", "ghp_synthetic", "xoxb-synthetic", "AKIASYNTHETICEXAMPLE", "AIzaSynThEtIc", "eyJsynthetic"]) {
      expect(out).not.toContain(part);
    }
    expect(out).toContain("Bearer [redacted]");
    expect(out).toContain("Basic [redacted]");
    expect(out.match(/\[redacted\]/g)!.length).toBe(9);
  });

  it("redacts private key blocks, url passwords, query values and assignments", () => {
    const pem = "-----BEGIN SYNTHETIC PRIVATE KEY-----\nAAAAbbbbCCCCdddd\n-----END SYNTHETIC PRIVATE KEY-----";
    expect(scrubSecrets(`see this\n${pem}\nand more`)).toBe("see this\n[redacted private key]\nand more");

    expect(scrubSecrets("postgres://me:pass%2Fword@db.test/x")).toBe("postgres://me:[redacted]@db.test/x");
    expect(scrubSecrets("https://a.test/cb?access_token=synthetic12345&ok=1")).toBe("https://a.test/cb?access_token=[redacted]&ok=1");
    expect(scrubSecrets("curl https://a.test/?api_key=syntheticKey123")).toBe("curl https://a.test/?api_key=[redacted]");
    expect(scrubSecrets('password: "syntheticPass1" and api_key=synthetic_key_123')).toBe("password: \"[redacted]\" and api_key=[redacted]");
    expect(scrubSecrets('{"client_secret": "syntheticSecretValue", "name": "mail"}')).toBe('{"client_secret": "[redacted]", "name": "mail"}');
    expect(scrubSecrets("https://hooks.slack.com/services/T00000000/B00000000/syntheticWebhookValue")).toBe("[redacted]");
  });

  it("redacts quoted assignments with spaces and escaped quotes, and keeps only clean capture urls", () => {
    expect(scrubSecrets('password="synthetic phrase 123"')).toBe('password="[redacted]"');
    expect(scrubSecrets(`'client_secret': "synthetic space value 123"`)).toBe(`'client_secret': "[redacted]"`);
    expect(scrubSecrets("password = 'synthetic \\'quoted\\' value'")).toBe("password = '[redacted]'");
    expect(cleanCaptureUrl("https://a.test/view?id=1")).toBe("https://a.test/view?id=1");
    expect(cleanCaptureUrl("https://a.test/view?api_key=syntheticKey123")).toBeUndefined();
    expect(cleanCaptureUrl("https://me:pass123@a.test/")).toBeUndefined();
    expect(cleanCaptureUrl(undefined)).toBeUndefined();
  });

  it("leaves ordinary text and short or word-like values alone, and is idempotent", () => {
    const ordinary = "The task list has 3 items.\nsecret: number\nBearer short\nsk-short is not a key.\nToken generator design";
    expect(scrubSecrets(ordinary)).toBe(ordinary);
    const once = scrubSecrets("Authorization: Bearer syntheticBearerToken0123456789\npassword=abc12345");
    expect(scrubSecrets(once)).toBe(once);
    expect(scrubSecrets("")).toBe("");
  });
});
