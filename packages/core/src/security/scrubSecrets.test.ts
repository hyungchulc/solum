import { describe, expect, it } from "vitest";
import { cleanCaptureUrl, removeSecrets, scrubSecrets } from "./scrubSecrets.js";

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

// All made up here. Mixed as a key is, and never one that opens anything.
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const madeUp = (length: number, salt = 7) => {
  let state = salt;
  return Array.from({ length }, () => LETTERS[(state = (state * 48271) % 2147483647) % 62]).join("");
};
const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const JWT = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: "made-up", name: "Nobody", n: 1234567890 })}.${madeUp(43)}`;
const KEY_LINES = Array.from({ length: 8 }, (_, index) => madeUp(64, index + 11));
const broken = (value: string, width: number, by = "\n") => value.match(new RegExp(`.{1,${width}}`, "g"))!.join(by);

/** No part of a secret that is long enough to tell something is left. */
function gone(text: string, secret: string, count = 1) {
  const { text: out, removed } = removeSecrets(text);
  const whole = out.replace(/\s+/g, ""), parts = secret.replace(/\s+/g, "");
  for (let index = 0; index + 8 <= parts.length; index += 4) expect(whole, text).not.toContain(parts.slice(index, index + 8));
  expect(out).not.toContain(secret);
  expect(out).toContain("[redacted");
  expect(removed, out).toBe(count);
  expect(removeSecrets(out)).toEqual({ text: out, removed: 0 });
  return out;
}

describe("removeSecrets", () => {
  it.each([
    ["sk-", madeUp(48)], ["sk-proj-", madeUp(60)], ["sk-ant-api03-", `${madeUp(40)}-${madeUp(40, 9)}`], ["ghp_", madeUp(36)], ["gho_", madeUp(36)], ["github_pat_", `${madeUp(22)}_${madeUp(59)}`],
    ["glpat-", madeUp(20)], ["npm_", madeUp(36)], ["xoxb-", `123456789012-${madeUp(24)}`], ["xapp-", `1-${madeUp(30)}`], ["AIza", madeUp(35)], ["hf_", madeUp(34)], ["sk_live_", madeUp(24)],
  ])("finds %s in a sentence, in quotes, in a value and in capital letters", (start, rest) => {
    expect(gone(`Use ${start}${rest}, please.`, rest)).toBe("Use [redacted], please.");
    expect(gone(`{"x": "${start}${rest}"}`, rest)).toBe('{"x": "[redacted]"}');
    gone(`열쇠는 ${start}${rest}입니다`, rest);
    gone(`MY_TOKEN=${start}${rest}`, rest);
    if (start !== "AIza") gone(`${start.toUpperCase()}${rest}`, rest);
  });

  it("finds a key that a narrow window has broken into lines, and leaves the line after it", () => {
    for (const width of [24, 37, 50]) {
      expect(gone(`Token below\n${broken(JWT, width)}\nand then more`, JWT)).toMatch(/^Token below\n\[redacted\]\n(?:[\w-]{1,7}\n)?and then more$/);
      gone(`Authorization: Bearer ${broken(JWT, width, "\r\n   ")}`, JWT);
    }
    gone(broken(`ghp_${madeUp(36)}`, 26), madeUp(36));
    const token = `ghp_${madeUp(36)}`;
    // One of each line, and what follows a whole one is not of it.
    expect(removeSecrets(`${token}\nsk-${madeUp(48)}\n${madeUp(24, 5)}x`).removed).toBe(2);
    const commit = "80ad3001f5c9e1d2b7a6c5d4e3f2a1b0c9d8e7f6";
    expect(scrubSecrets(`Bearer ${madeUp(48)}\n${commit}\nsrc/components/App2.tsx`)).toBe(`Bearer [redacted]\n${commit}\nsrc/components/App2.tsx`);
  });

  it("finds private keys with lines that OCR has changed, and those with only one end on the screen", () => {
    const key = KEY_LINES.join("\n");
    expect(gone(`before\n-----BEGIN OPENSSH PRIVATE KEY-----\n${key}\n-----END OPENSSH PRIVATE KEY-----\nafter`, key)).toBe("before\n[redacted private key]\nafter");
    gone(`—-BEGIN RSA PRIVATE\nKEY—\n${broken(KEY_LINES.join(""), 33, "\n\n  ")}\n—END RSA PRIVATE KEY—-`, key);
    gone(`"private_key": "-----BEGIN PRIVATE KEY-----\\n${KEY_LINES.join("\\n")}\\n-----END PRIVATE KEY-----\\n"`, key);
    expect(gone(`-----BEGIN PRIVATE KEY-----\n${key}\n\nThe rest of the page`, key)).toBe("[redacted private key]\n\nThe rest of the page");
    expect(gone(`The page above\n${key}\n-----END PRIVATE KEY-----`, key)).toBe("The page above\n[redacted private key]");
    gone(`-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,00FF\n\n${key}`, key);
    // Two of them are two, and the text between them stays.
    const one = `-----BEGIN PRIVATE KEY-----\n${key}\n-----END PRIVATE KEY-----`;
    expect(removeSecrets(`${one}\nbetween\n${one}`)).toEqual({ text: "[redacted private key]\nbetween\n[redacted private key]", removed: 2 });
  });

  it.each([
    ["password: hunter2", "hunter2"], ["PASSWORD =  Qw3rty!x", "Qw3rty!x"], ["비밀번호: abc1234입니다", "abc1234"], ["비밀번호 : letmein", "letmein"], ["パスワード：Abc12345です", "Abc12345"],
    ["비밀번호: abc1234".normalize("NFD"), "abc1234"], ["パスワード：Abc12345".normalize("NFD"), "Abc12345"], ["暗証番号: 1234", "1234"], ["암호 = 'my dog 7'", "my dog 7"], ["パスワード：「abc 123x」", "abc 123x"],
    ["DB_PASSWORD=s3cr3t,x!9", "s3cr3t,x!9"], ["dbPassword: 'x9y8z7'", "x9y8z7"], ["Password (WPA2): homenet12", "homenet12"], ["password: hunter username: bob", "hunter"],
    ["mysql --password hunter22 -u me", "hunter22"], ['{"password":"p@ss w0rd","user":"bob"}', "p@ss w0rd"], ['{\\"token\\":\\"a1b2c3d4e5\\"}', "a1b2c3d4e5"], ["<password>abc123</password>", "abc123"],
    [`aws_secret_access_key = ${madeUp(20)}/${madeUp(19)}`, madeUp(20)], ["X-Api-Key: a1b2c3d4e5f6", "a1b2c3d4e5f6"], ["https://me:p@ss:w0rd@db.test/x", "p@ss:w0rd"], ["redis://:s3cret@h.test:1", "s3cret"],
    ["https://a.test/?next=https%3A%2F%2Fb.test%3Ftoken%3Dab12cd34%26x%3D1", "ab12cd34"], ["Authorization: Basic bWFkZTp1cA==", "bWFkZTp1cA=="], ["BASIC   bWFkZTp1cHg=", "bWFkZTp1cHg="], ["bearer\n  abcdefg12345", "abcdefg12345"],
  ])("takes the value out of %s", (text, secret) => {
    gone(text, secret);
    gone(`위 줄\n${text}\n아래 줄`, secret);
  });

  it("keeps what stands around a value", () => {
    expect(scrubSecrets("비밀번호: abc1234입니다. 다음 회의는 3시")).toBe("비밀번호: [redacted]입니다. 다음 회의는 3시");
    expect(scrubSecrets("password=abc123,user=bob;pw=x9y8;z=1")).toBe("password=[redacted],user=bob;pw=[redacted];z=1");
    expect(scrubSecrets("curl https://u:p1@h.test/ (password: abc123).")).toBe("curl https://u:[redacted]@h.test/ (password: [redacted]).");
    expect(removeSecrets(`password: ${JWT}`)).toEqual({ text: "password: [redacted]", removed: 1 });
  });

  it.each([
    "550e8400-e29b-41d4-a716-446655440000", "commit 80ad3001f5c9e1d2b7a6c5d4e3f2a1b0c9d8e7f6", `sha256:${"0123456789abcdef".repeat(4)}`, "010-1234-5678, +82 10 1234 5678, 03-1234-5678", `data:image/png;base64,${madeUp(400)}/+${madeUp(400, 3)}==`,
    "data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbXX0=", "4111 1111 1111 1111", "주문번호 2030010212345678", "비밀번호를 잊으셨습니까?", "비밀번호: 8자 이상 영문, 숫자를 섞어 주십시오", "비밀번호:\n로그인", "암호화: AES-256-GCM",
    "パスワードを忘れた場合", "パスワード：８文字以上", "토큰 사용량: 128000", "Basic understanding of TypeScript", "bearer of news", "Bearer certificates", "sk-fading-circle-container", "disk-usage-2024-report-final", "Password: must be 8+ characters", "Password: ••••••••", "Password: ********",
    "Password:\nLogin", "Password: changed 3 days ago", "password: string;", "password: required", "password: process.env.DB_PASSWORD,", "const password = getPassword(user)", "password: ${DB_PASSWORD}", "password: mac.password,", 'password: "Enter your password"', '"password": "비밀번호를 입력하십시오"',
    "PWD=/Users/me/project2", "PASS src/a.test.ts", "pass: 12 fail: 0", "bypass: abc12345", "max_tokens: 8192", "token: SyntaxKind.EndOfFileToken", "token = String(token).slice(0, 3)", "secret: top-secret", "git@github.com:a/b2.git", "https://a.test:8080/x@y", "https://a.test/?design=abcd1234", "http://localhost:3000?user=bob@a.test",
    "-----BEGIN PRIVATE KEY----- is how it begins", "- Begin private key rotation", `-----BEGIN CERTIFICATE-----\n${KEY_LINES.join("\n")}\n-----END CERTIFICATE-----`, "npm_config_registry=https://r.test",
  ])("leaves %s as it is", (text) => {
    expect(removeSecrets(text)).toEqual({ text, removed: 0 });
  });

  it("goes over a megabyte that was made to be slow in little time, and finds nothing more in what it gives back", { timeout: 60_000 }, () => {
    const pieces = [
      "a", "a-", "a.", "A1b2", "eyJaaaaaaaaaaaa-", "eyJ.", "-", "—BEGIN ", "-----BEGIN PRIVATE KEY-----", "-----END PRIVATE KEY-----", `-----BEGIN PRIVATE KEY-----\n${madeUp(20)}\n`, "password", "password:", "password: ", "password='", 'password="\\', "password:process.env.",
      "password(", "비밀번호", "비밀번호:", "pw='x ", "pw=`", "token=a", "?-------", "?token=", "%3Ftoken%3D", "bearer ", "bearer.", "basic aaaaaaaa ", 'authorization: "', "sk-", "sk-\n", `sk-${madeUp(17)}\n`, `ghp_${madeUp(8)}\n`, "a://", "a://a:", "ab://u:p@", " ", "\n", "'", "<password>", "--token ", ")", ".", "[redacted]",
    ];
    const megabyte = (piece: string) => piece.repeat(Math.ceil(1_048_576 / piece.length)).slice(0, 1_048_576);
    for (const text of [...pieces.map(megabyte), ...["password=", 'password: "', "Bearer ", "eyJ", "sk-", "https://a:", "?token="].flatMap((start) => ["a", ")", "a ", "&", "\\", "."].map((piece) => start + megabyte(piece)))]) {
      const before = performance.now(), { text: out } = removeSecrets(text);
      // About 0.1 s on an idle machine. What goes back over the text again and again takes minutes.
      expect(performance.now() - before, text.slice(0, 40)).toBeLessThan(5000);
      expect(removeSecrets(out).text, text.slice(0, 40)).toBe(out);
    }
  });
});
