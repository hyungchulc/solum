/**
 * Takes keys and passwords out of captured text before anything keeps it: nobody chose to write a screen down.
 *
 * It knows formats and labels, and no secret that has neither. A password in an ordinary field, one that a sentence tells, one in a
 * picture and one that was read wrongly stay. Text that the user writes never comes here.
 *
 * Every matcher looks at the text as it came and only notes where something is, so that none sees what another has left, and one
 * secret that two of them find counts once. A capture can hold a megabyte of anything, so each one goes over it once: patterns begin
 * at a fixed word and have limits, and what can be long is taken whole and judged afterwards.
 */

const REDACTED = "[redacted]", REDACTED_KEY = "[redacted private key]";

interface Span { start: number; end: number; key?: true }
type Matcher = (text: string) => Span[];

/** How often small letters, capitals and digits take turns, for each character. Under 0.2 in words, about 0.5 in keys. */
function turns(value: string): number {
  let count = 0, before = 0;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    const kind = code >= 97 && code <= 122 ? 1 : code >= 65 && code <= 90 ? 2 : code >= 48 && code <= 57 ? 3 : 0;
    if (kind && before && kind !== before) count++;
    before = kind;
  }
  return count / (value.length || 1);
}
const looksRandom = (value: string) => turns(value) >= 0.25;
const hasDigit = (value: string) => /\d/.test(value);
const mixed = (value: string) => hasDigit(value) && /[A-Za-z]/.test(value);

function at(pattern: RegExp, text: string, index: number): RegExpExecArray | null {
  pattern.lastIndex = index;
  return pattern.exec(text);
}

/** Tokens that say what they are. `full` is the length of those that always have the same, after which no other line belongs to them. */
const TOKENS: { start: RegExp; body: RegExp; min: number; full?: number }[] = [
  { start: /^sk-/i, body: /[\w-]*/y, min: 16 },
  { start: /^[sr]k_(?:live|test)_/i, body: /\w*/y, min: 16 },
  { start: /^gh[pousr]_/i, body: /[A-Za-z0-9]*/y, min: 20, full: 36 },
  { start: /^(?:github_pat_|gl(?:pat|dt|rt|ptt|oas)-|whsec_|GOCSPX-)/i, body: /[\w-]*/y, min: 20 },
  { start: /^npm_/i, body: /[A-Za-z0-9]*/y, min: 30, full: 36 },
  { start: /^hf_/i, body: /[A-Za-z0-9]*/y, min: 30, full: 34 },
  { start: /^(?:shp(?:at|ca|pa|ss)|dop_v1)_/i, body: /[a-f0-9]*/iy, min: 32 },
  { start: /^x(?:ox[abeoprs]|app)-/i, body: /[\w-]*/y, min: 10 },
  { start: /^AIza/, body: /[\w-]*/y, min: 30, full: 35 },
  { start: /^(?:ya29|SG)\./, body: /[\w.-]*/y, min: 20 },
];
const TOKEN_START = "sk-|[sr]k_(?:live|test)_|gh[pousr]_|github_pat_|gl(?:pat|dt|rt|ptt|oas)-|whsec_|GOCSPX-|npm_|hf_|(?:shp(?:at|ca|pa|ss)|dop_v1)_|x(?:ox[abeoprs]|app)-|AIza|ya29\\.|SG\\.";
const TOKEN = new RegExp(`(?<![A-Za-z0-9])(?:${TOKEN_START})`, "gi");
const BEGINS_TOKEN = new RegExp(`^(?:${TOKEN_START}|eyJ|AKIA|ASIA)`, "i");
const AWS_KEY = /(?<![A-Za-z0-9])A[KS]IA[0-9A-Z]{16}(?![A-Za-z0-9])/g;
const WEBHOOK = /https:\/\/(?:hooks\.slack\.com\/services|(?:\w{1,10}\.)?discord(?:app)?\.com\/api\/webhooks)\/[\w/-]{20,}/gi;

const NEXT_LINE = /[ \t]*\r?\n[ \t]*([\w.~+/-]+={0,2})(?=$|[\s"'`,;)\]}<\\])/y;
/** What people read and look for: a commit, a checksum, a UUID. */
const HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

/**
 * Where a key ends that a narrow window has broken into lines. The next line belongs to it when it has nothing but more of the same,
 * and is about as long as the one before, or shorter. An end of fewer than 8 characters is left, since it could as well be a word.
 */
function overLines(text: string, end: number): number {
  for (let next = at(NEXT_LINE, text, end); next; next = at(NEXT_LINE, text, end)) {
    const more = next[1]!, line = text.slice(Math.max(0, end - 400), end), width = line.length - line.lastIndexOf("\n") - 1;
    if (more.length < 8 || more.length > Math.max(width, 20) * 1.25 || !looksRandom(more) || HASH.test(more)
      || (BEGINS_TOKEN.test(more) && !line.endsWith("."))) break;
    end += next[0].length;
  }
  return end;
}
const joined = (text: string, start: number, end: number) => text.slice(start, end).replace(/\s+/g, "");

const tokens: Matcher = (text) => {
  const found: Span[] = [];
  TOKEN.lastIndex = 0;
  for (let match = TOKEN.exec(text); match; match = TOKEN.exec(text)) {
    const start = match.index, from = TOKEN.lastIndex;
    const kind = TOKENS.find((token) => token.start.test(match![0]));
    if (!kind) continue;
    const alone = from + at(kind.body, text, from)![0].length;
    const end = kind.full && alone - from >= kind.full ? alone : overLines(text, alone), body = joined(text, from, end);
    // `sk-` begins names of classes in style sheets too. A key has one long part that is no word.
    const isKey = body.length >= kind.min && (hasDigit(body) || looksRandom(body))
      && (!/^sk-$/i.test(match[0]) || body.split(/[-_]/).some((part) => part.length >= 12 && hasDigit(part)));
    if (isKey) found.push({ start, end });
    TOKEN.lastIndex = isKey ? end : Math.max(alone, from);
  }
  for (const pattern of [AWS_KEY, WEBHOOK]) for (const { index, 0: { length } } of text.matchAll(pattern)) found.push({ start: index, end: index + length });
  return found;
};

const JWT = /(?<![A-Za-z0-9])eyJ[\w.-]*/g;
/** With the end missing, a JWT is known by its header. Other JSON in base64, such as a source map, is no secret. */
const hasHeader = (value: string) => /"(?:alg|enc)"/.test(Buffer.from(value.split(".")[0]!.slice(0, 400), "base64url").toString("latin1"));

const jwts: Matcher = (text) => {
  const found: Span[] = [];
  JWT.lastIndex = 0;
  for (let match = JWT.exec(text); match; match = JWT.exec(text)) {
    let end = overLines(text, JWT.lastIndex);
    while (text[end - 1] === ".") end--;
    const value = joined(text, match.index, end);
    if (value.length < 24 || !(/^[\w-]{10,}\.[\w-]{4,}/.test(value) || hasHeader(value))) continue;
    found.push({ start: match.index, end });
    JWT.lastIndex = end;
  }
  return found;
};

/** OCR makes one long dash of several, and breaks the line anywhere. */
const PEM = /(?:-{2,10}|[–—][-–—]{0,9})\s{0,3}(BEGIN|END)\s{1,3}(?:[A-Z0-9]{1,20}\s{1,3}){0,4}PRIVATE\s{1,3}KEY(?:\s{1,3}BLOCK)?\s{0,3}[-–—]{1,10}/g;
/** Also as it is in JSON and in environment files, on one line. */
const LINE_END = /\r?\n|(?:\\r)?\\n/g;
const PEM_LIMIT = 20_000;

function isKeyLine(line: string, after: boolean): boolean {
  const value = line.replace(/["'\s\\]/g, "");
  if (!value) return true;
  if (/^(?:Proc-Type|DEK-Info|Version|Comment):/.test(value)) return true;
  if (/^[A-Za-z0-9+/=]+$/.test(value) && !/[A-Za-z]\s+[A-Za-z]/.test(line.trim())) return value.length >= 40 || (value.length >= (after ? 1 : 16) && (looksRandom(value) || value.endsWith("=")));
  // One or two characters that OCR has read wrongly do not end a key.
  return value.length >= 24 && looksRandom(value) && value.replace(/[A-Za-z0-9+/=]/g, "").length <= value.length / 10;
}

function linesOf(text: string, start: number, end: number): Span[] {
  const lines: Span[] = [];
  let from = start;
  for (const { index, 0: { length } } of text.slice(start, end).matchAll(LINE_END)) {
    lines.push({ start: from, end: start + index });
    from = start + index + length;
  }
  return [...lines, { start: from, end }];
}

const privateKeys: Matcher = (text) => {
  const marks = [...text.matchAll(PEM)].map((match) => ({ begins: match[1] === "BEGIN", start: match.index, end: match.index + match[0].length }));
  const found: Span[] = [];
  /** The lines of the key that are on the screen, from the mark on. */
  const follow = (lines: Span[]) => {
    const key: Span[] = [];
    for (const line of lines) {
      const value = text.slice(line.start, line.end);
      if (!isKeyLine(value, !!key.length)) break;
      if (value.trim()) key.push(line);
    }
    return key.at(-1);
  };
  for (let i = 0; i < marks.length; i++) {
    const mark = marks[i]!, next = marks[i + 1];
    if (mark.begins && next && !next.begins && next.start - mark.end <= PEM_LIMIT) {
      const inside = text.slice(mark.end, next.start);
      // A page that explains the format has both lines too, and no key.
      if (hasDigit(inside) || /[A-Za-z0-9+/=]{16}/.test(inside)) found.push({ start: mark.start, end: next.end, key: true });
      i++;
    } else if (mark.begins) {
      const last = follow(linesOf(text, mark.end, Math.min(next?.start ?? text.length, mark.end + PEM_LIMIT)));
      if (last) found.push({ start: mark.start, end: last.end, key: true });
    } else {
      const first = follow(linesOf(text, Math.max(marks[i - 1]?.end ?? 0, mark.start - PEM_LIMIT), mark.start).reverse());
      if (first) found.push({ start: first.start, end: mark.end, key: true });
    }
  }
  return found;
};

const AUTH = /(?<![A-Za-z0-9])(authorization\\?["']?\s*[:=]\s*\\?["']?)?(bearer|basic)\s+([\w.~+/-]+={0,2})/gi;

const headers: Matcher = (text) => {
  const found: Span[] = [];
  AUTH.lastIndex = 0;
  for (let match = AUTH.exec(text); match; match = AUTH.exec(text)) {
    const [, header, scheme, value] = match as unknown as [string, string | undefined, string, string];
    const start = AUTH.lastIndex - value.length;
    // Both are words of every day: "basic understanding", "bearer of news".
    const isSecret = header ? value.length >= 6
      : value.length >= 8 && (scheme.toLowerCase() === "bearer" ? mixed(value) || looksRandom(value)
        : (value.length >= 16 && looksRandom(value)) || /^[\x20-\x7e]{1,200}:[\x20-\x7e]*$/.test(Buffer.from(value.slice(0, 1000), "base64").toString("latin1")));
    const end = isSecret ? overLines(text, AUTH.lastIndex) : start;
    if (isSecret) found.push({ start, end });
    AUTH.lastIndex = end;
  }
  return found;
};

const URL_PASSWORD = /(?<![A-Za-z0-9+.-])[a-z][a-z0-9+.-]{1,30}:\/\/[^/\s:@"'<>]{0,256}:([^/\s]{1,1024})@/dgi;
const QUERY = /(?:[?&#]|%3F|%26)[\w.-]{0,40}?(?:token|secret|password|passwd|pwd|api[_-]?key|auth|signature|sig)(?:=|%3D)((?:(?!%26)[^&#\s"'<>]){4,})/dgi;
const addresses: Matcher = (text) => [URL_PASSWORD, QUERY].flatMap((pattern) => [...text.matchAll(pattern)].flatMap(({ 1: value, indices }) =>
  // The last is the port of an address without a path.
  /^(?:\[redacted\b|(?:true|false|null|none)$|\d{1,5}[?#])/i.test(value!) ? [] : [{ start: indices![1]![0], end: indices![1]![1] }]));

const PASSWORD_WORDS = ["password", "passwd", "passphrase", "passcode", "pwd", "pw", "pass", "비밀번호", "비밀 번호", "비번", "암호", "패스워드", "パスワード", "暗証番号", "密码", "密碼"];
const KEY_WORDS = ["api[ _-]?key", "(?:access|secret|private|signing|encryption)[ _-]?key", "secret", "token", "authorization", "API ?키", "인증 ?키", "시크릿", "토큰", "APIキー", "シークレット", "トークン"];
/** A file can hold Korean and Japanese letters in parts. */
const words = (list: string[]) => [...new Set(list.flatMap((word) => [word, word.normalize("NFD")]))].join("|");
const LABEL = new RegExp(`(${words(PASSWORD_WORDS)})|(?:${words(KEY_WORDS)})`, "gi");
const SEPARATOR = /\d?\\?["'`”’」]?\s{0,8}(?:[(（][^()（）\n]{0,20}[)）]\s{0,3})?[:=：＝]{1,3}>?\s{0,8}/y;
const FLAG = /(?:^|\s)--?[\w-]{0,30}$/, FLAG_SPACE = /[ \t]{1,8}(?!-)/y;
const XML = /<[\w:.-]{0,40}?(?:password|passwd|pwd|secret|token|api[_-]?key)>([^<\s]{4,1024})<\//dgi;

const QUOTED: [open: string, value: RegExp][] = [
  ['\\"', /((?:(?!\\")[^\r\n]){0,1024})\\"/y], ['"', /((?:\\.|[^"\\\r\n]){0,1024})"/y], ["'", /((?:\\.|[^'\\\r\n]){0,1024})'/y], ["`", /((?:\\.|[^`\\\r\n]){0,1024})`/y],
  ["“", /([^”\r\n]{0,1024})”/y], ["‘", /([^’\r\n]{0,1024})’/y], ["「", /([^」\r\n]{0,1024})」/y],
];
/** Latin letters, digits and signs, because Korean and Japanese go on right behind it. A sign that ends a value in code only does so where something like that follows. */
const PLAIN = /(?:[^\s"'`&,;<\u0250-\uffff]|["'`&,;<](?!$|[\s)\]}>,;/\u0250-\uffff]|[\w.-]{1,40}["']?\s{0,4}[=:]))+/y;

/** Names of a value in a program, and what stands in a template. */
const REFERENCE = /^(?:\[redacted\b|<[A-Za-z _-]*>?$|\{[A-Za-z_.]+\}?$|\{\{|\$\{|\$\(|\$[A-Z_]+$|%(?:s|\(\w+\)s|[A-Z_]+%)$|[A-Z]+(?:_[A-Z]+)+$|https?:\/\/|(?:process|os|env|import|config|settings|self|this|req|request|props|state|options|params|args|body|data|user|form|event)\.[A-Za-z_$]|[A-Za-z_$][A-Za-z_$.]*\([^\d]*$)/;
const NAMES = /pass|secret|token|hash|input|value|field|user|form/i;
const ORDINARY = new Set(("required optional string text number boolean char varchar null none true false undefined unknown empty blank missing hidden visible shown "
  + "invalid incorrect wrong correct valid weak strong medium good fair protected encrypted disabled enabled changed updated reset expired saved copied forgot forgotten "
  + "please enter type choose create confirm change show hide must should your this that same see use only here login next cancel submit continue with from function async await new return").split(" "));
/** Another word right behind it makes it the beginning of a sentence, except for the next label. */
const GOES_ON = /[ \t]+(?![\w.-]{1,30}\s{0,4}[:=])\p{L}/uy;

/** Longer than any word or name. It is not looked at any further, which would take long. */
const SURELY = 100;

function isPassword(value: string, goesOn: boolean): boolean {
  if (value.length > SURELY) return true;
  if (REFERENCE.test(value) || /^0x[0-9a-f]{1,8}\W*$/i.test(value)) return false;
  // Such as `mac.password` and `login(user.name)`.
  if (/^[A-Za-z_$]+(?:\.[A-Za-z_$]+)+[)\],;]*$/.test(value) && (NAMES.test(value) || /[)\],;]$/.test(value))) return false;
  const bare = value.replace(/[.,;:!?)\]}]+$/, "");
  if (/\s/.test(bare)) {
    // Words in quotes: a passphrase, or a text that an app shows.
    if (/[^\u0000-\u024f]/.test(bare)) return bare.split(/[\s\u0250-\uffff]+/).some((word) => word.length >= 6 && mixed(word));
    return !/pass(?:word|phrase|code)/i.test(bare) && !ORDINARY.has(bare.split(/\s/)[0]!.toLowerCase());
  }
  if (bare.length < 4 || /^\d{1,3}[-~+/]\d{0,3}$/.test(bare) || /^[*._-]+$/.test(bare)) return false;
  if (/^\p{L}+$/u.test(bare)) return /[A-Za-z]/.test(bare) && !goesOn && !ORDINARY.has(bare.toLowerCase()) && !NAMES.test(bare);
  return true;
}

/** Keys are made by programs. Without quotes, much that follows such a label is the name of something in a program. */
function isKey(value: string, quoted: boolean, label: string): boolean {
  if (value.length > SURELY) return true;
  const bare = value.replace(/[.,;:!?)\]}]+$/, "");
  if (bare.length < 8 || REFERENCE.test(value)) return false;
  if (bare.length >= 20 && (turns(bare) >= 0.45 || (hasDigit(bare) && looksRandom(bare)))) return true;
  if (quoted) return mixed(bare) || (bare.length >= 16 && /^[\w.~+/-]*[a-z][A-Z][\w.~+/-]*$/.test(bare) && !/token/i.test(label));
  return mixed(bare) && /^[\w.~+/=:|-]+$/.test(bare);
}

const labelled: Matcher = (text) => {
  const found: Span[] = [];
  LABEL.lastIndex = 0;
  for (let match = LABEL.exec(text); match; match = LABEL.exec(text)) {
    const label = match[0], from = LABEL.lastIndex, before = text[match.index - 1] ?? "";
    if (/^[A-Za-z]/.test(label)) {
      // DB_PASSWORD and dbPassword, but not "bypass" or "compass".
      const camel = /[a-z]/.test(before) && /^[A-Z]/.test(label);
      if (/[A-Za-z]/.test(before) && !camel) continue;
      if (/^pass$/i.test(label) && !camel && !/[_-]/.test(before)) continue;
    }
    const separator = at(SEPARATOR, text, from) ?? (FLAG.test(text.slice(Math.max(0, match.index - 32), match.index)) ? at(FLAG_SPACE, text, from) : null);
    if (!separator) continue;
    let start = from + separator[0].length, end = 0, value = "";
    const quote = QUOTED.find(([open]) => text.startsWith(open, start)), inside = quote && at(quote[1], text, start + quote[0].length);
    if (quote) start += quote[0].length;
    if (inside) value = inside[1]!;
    else value = at(PLAIN, text, start)?.[0] ?? "";
    LABEL.lastIndex = Math.max(from, start);
    if (!value) continue;
    // The working folder of a shell.
    if (/^pwd$/i.test(label) && /^(?:[/~]|[A-Za-z]:\\)/.test(value)) continue;
    end = start + value.length;
    // On the next line it can as well be the next thing of a form.
    if (separator[0].includes("\n") && !(mixed(value) && value.length >= (match[1] ? 6 : 16))) continue;
    if (!(match[1] ? isPassword(value, !inside && !!at(GOES_ON, text, end)) : isKey(value, !!inside, label))) continue;
    // The point or the bracket behind it is not of it.
    if (!inside && value.length <= SURELY) end -= /[.,;:)\]}]*$/.exec(value)![0].length;
    if (!inside && !match[1] && end === start + value.length) end = overLines(text, end);
    found.push({ start, end });
    LABEL.lastIndex = end;
  }
  for (const { 1: value, indices } of text.matchAll(XML)) if (isPassword(value!, false)) found.push({ start: indices![1]![0], end: indices![1]![1] });
  return found;
};

const MATCHERS = [privateKeys, tokens, jwts, headers, addresses, labelled];

function pass(text: string, again: boolean): { text: string; removed: number } {
  const spans = MATCHERS.flatMap((matcher) => matcher(text)).sort((a, b) => a.start - b.start || b.end - a.end);
  let out = "", place = 0, removed = 0;
  for (let i = 0; i < spans.length;) {
    let { start, end, key } = spans[i]!;
    for (i++; i < spans.length && spans[i]!.start < end; i++) {
      end = Math.max(end, spans[i]!.end);
      key ||= spans[i]!.key;
    }
    out += text.slice(place, start) + (key ? REDACTED_KEY : REDACTED);
    // One that an earlier pass has counted is no second one.
    if (!again || !text.slice(start, end).includes("[redacted")) removed++;
    place = end;
  }
  return { text: out + text.slice(place), removed };
}

/**
 * The text without what looks like a key or a password, and how many of them there were. Which ones is told nowhere. What stands
 * around one can look like another as soon as it is gone, so it ends when nothing is found any more, and then again finds nothing.
 */
export function removeSecrets(text: string): { text: string; removed: number } {
  let removed = 0;
  for (let round = 0; round < 5; round++) {
    const next = pass(text, round > 0);
    if (next.text === text) break;
    text = next.text;
    removed += next.removed;
  }
  return { text, removed };
}

/**
 * Where `removeSecrets` finds a secret in the text as it came, merged the same way it replaces them: one secret that two
 * matchers see is one span. Nothing is changed here, so a caller can put another placeholder in its place (#292).
 */
export function secretSpans(text: string): { start: number; end: number }[] {
  const spans = MATCHERS.flatMap((matcher) => matcher(text)).sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: { start: number; end: number }[] = [];
  for (let i = 0; i < spans.length;) {
    const start = spans[i]!.start;
    let end = spans[i]!.end;
    for (i++; i < spans.length && spans[i]!.start < end; i++) end = Math.max(end, spans[i]!.end);
    merged.push({ start, end });
  }
  return merged;
}

export const scrubSecrets = (text: string): string => removeSecrets(text).text;

/**
 * The same for JSON. A line break in its text is two characters, a backslash and an n, so a label or a key at the start of a line
 * looks like the end of a word there. So each text in it is looked at as it was said, and then the whole, because a name can be the
 * label of its value. What is no JSON is looked at as text.
 */
export function scrubJson(json: string): string {
  const said = (value: unknown): unknown => (typeof value === "string" ? scrubSecrets(value) : Array.isArray(value) ? value.map(said)
    : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([name, one]) => [scrubSecrets(name), said(one)])) : value);
  try {
    json = JSON.stringify(said(JSON.parse(json)));
  } catch { /* Damaged, and still looked at below. */ }
  return scrubSecrets(json);
}

/** The address of a capture, or nothing when it carries a secret, since a link without it would no longer work. */
export const cleanCaptureUrl = (url: string | undefined): string | undefined => (url !== undefined && scrubSecrets(url) === url ? url : undefined);
