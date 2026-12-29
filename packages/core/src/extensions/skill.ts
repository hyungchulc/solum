import { createHash } from "node:crypto";
import { detectSuspiciousDirectives } from "../security/provenanceGate.js";
import { scrubSecrets } from "../security/scrubSecrets.js";
import { told } from "../texts.js";

/** One file of a skill. `path` is seen from its folder, with "/". */
export interface SkillFile { path: string; executable: boolean; content: Buffer }

export const SKILL_FILE = "SKILL.md";
/** Enough for the skills that others publish, with their fonts and templates. */
export const SKILL_LIMITS = { files: 300, bytes: 10 * 1024 * 1024, depth: 8, text: 200 * 1024 };
const SHOWN_FILE = 64 * 1024, SHOWN_ALL = 512 * 1024, LISTED = 30;

/** What systems and programs leave in a folder by themselves. It is neither taken nor does it count as a change. */
export const isLeftover = (name: string) => name === ".DS_Store" || name === "Thumbs.db" || name === "__pycache__";

/**
 * Letters that a person cannot see, or that turn the text around them or break its line. One joiner or variant stays out of it, because
 * emoji and some languages need them. More in a row can carry a message.
 */
const HIDDEN = /(?![\u200c\u200d\ufe00-\ufe0f])\p{Default_Ignorable_Code_Point}|(?<=[\u200c\u200d])[\u200c\u200d]|(?<=[\ufe00-\ufe0f])[\ufe00-\ufe0f]|\r(?!\n)|[\0-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028\u2029\u2800\ufff9-\ufffb]/gu;
const WINDOWS_NAME = /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[\d\u00b9\u00b2\u00b3])\s*(\.|$)/i;

/** One name in a path, that means the same on every system and that a person can read. */
const isPlainName = (name: string) =>
  name !== "" && name !== "." && name !== ".." && Buffer.byteLength(name) <= 255 && !/[<>:"\\|?*/]/.test(name) && name.search(HIDDEN) < 0 && !/[\t\r\n\u200c\u200d]|\p{Surrogate}/u.test(name) && !/^\s|[\s.]$/.test(name) && !WINDOWS_NAME.test(name);

/** Refuses a list of files that could not be written as it is, before any of them is fetched. Gives their paths in one form. */
export function checkedPaths(files: { path: string; size: number }[]): string[] {
  if (files.length > SKILL_LIMITS.files) throw told(TypeError, "This skill has more than {count} files, so Solum does not take it.", { count: SKILL_LIMITS.files });
  if (files.reduce((sum, { size }) => sum + size, 0) > SKILL_LIMITS.bytes) throw told(TypeError, "This skill is larger than {count} MB, so Solum does not take it.", { count: SKILL_LIMITS.bytes / 1024 / 1024 });
  // Many disks take "A" and "a", or two ways to write "é", for the same.
  const names = new Map<string, string>();
  return files.map(({ path }) => {
    const parts = path.normalize("NFC").split("/"), odd = () => told(TypeError, "Solum does not take the file \"{file}\", because its name would not be the same on every computer.", { file: path.replace(HIDDEN, "?").slice(0, 200) });
    if (parts.length > SKILL_LIMITS.depth) throw told(TypeError, "This skill has folders that are more than {count} deep, so Solum does not take it.", { count: SKILL_LIMITS.depth });
    if (!parts.every(isPlainName)) throw odd();
    for (let end = 1; end <= parts.length; end++) {
      const exact = parts.slice(0, end).join("/") + (end < parts.length ? "/" : ""), key = exact.replace(/\/$/, "").toUpperCase().toLowerCase().normalize("NFC"), other = names.get(key);
      if (other !== undefined && (other !== exact || end === parts.length)) throw odd();
      names.set(key, exact);
    }
    return parts.join("/");
  });
}

const sha256 = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
/** Windows has no mark for what can be started. */
const HAS_MODES = process.platform !== "win32";
/** The same for the same files. */
export const digestOf = (files: SkillFile[]): string =>
  sha256(JSON.stringify(files.map(({ path, executable, content }) => [path, HAS_MODES && executable, sha256(content)]).sort(([one], [other]) => (one! < other! ? -1 : 1))));

/** Files that are there to keep secrets. An example of one is none. */
const SECRET_FILE = /(^|\/)(\.env(?!\.(example|sample|template|dist)$)(\.[^/]*)?|\.netrc|\.pypirc|credentials\.json|id_(rsa|dsa|ecdsa|ed25519)|[^/]*\.(p12|pfx))$/i;

/** A file as text, or nothing when it is something else. */
export function textOfFile(content: Buffer): string | undefined {
  if (content.includes(0)) return undefined;
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(content); } catch { return undefined; }
}

export interface SkillFront {
  name: string;
  description: string;
  /** Everything else at the top of the file, as it is written there. */
  others: { name: string; value: string }[];
  /** A colon in a text without quotes. Some programs refuse that. */
  loose: boolean;
  /** Longer than the format allows. Others publish such skills too, and not every CLI takes them. */
  long: boolean;
}

const MOST_WORDS = 1024, TAKEN_WORDS = 4096;
/** Every CLI takes these, and each is a plain name of a folder. */
export const isSkillName = (name: string) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) && name.length <= 64 && !WINDOWS_NAME.test(name) && !["synced", "anthropic-skills"].includes(name);

const unreadable = (line: number) => told(TypeError, "Solum does not understand line {line} of SKILL.md, so it does not take this skill.", { line });
const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", '"': '"', "\\": "\\", "/": "/", " ": " " };

/** A text of YAML, in the ways to write one that skills use. Anything else is refused, not guessed. */
function scalar(first: string, more: string[], line: number): { value: string; loose: boolean } {
  if (/^[|>][+-]?(\s+#.*)?$/.test(first)) {
    const indent = /^ */.exec(more.find((one) => one.trim()) ?? "")![0].length;
    if (more.some((one) => one.trim() && !one.startsWith(" ".repeat(indent)))) throw unreadable(line);
    const all = more.map((one) => one.slice(indent).trimEnd());
    return { value: (first[0] === "|" ? all.join("\n") : all.join("\n").replace(/([^\n])\n(?!\n)/g, "$1 ").replace(/\n{2,}/g, "\n")).trim(), loose: false };
  }
  const words = [first, ...more.map((one) => one.trim()).filter(Boolean)];
  if (/^["']/.test(first)) {
    const all = words.join(" "), double = /^"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/.exec(all), single = /^'((?:[^']|'')*)'\s*(?:#.*)?$/.exec(all);
    if (single) return { value: single[1]!.replace(/''/g, "'").trim(), loose: false };
    if (!double) throw unreadable(line);
    return {
      loose: false,
      value: double[1]!.replace(/\\(?:x([\da-f]{2})|u([\da-f]{4})|(.))/gi, (_, short: string, long: string, one: string) => {
        if (short ?? long) return String.fromCharCode(Number.parseInt(short ?? long, 16));
        if (!Object.hasOwn(ESCAPES, one)) throw unreadable(line);
        return ESCAPES[one]!;
      }).trim(),
    };
  }
  if (/^([&*!{}[\]%@`,|>#]|[-?:](\s|$))/.test(first)) throw unreadable(line);
  const value = words.map((one) => one.replace(/(^|\s)#.*$/, "").trim()).filter(Boolean).join(" ");
  return { value, loose: /:(\s|$)/.test(value) };
}

/**
 * The top of a SKILL.md, by https://agentskills.io/specification (read on 2026-12-29). Only the name and the description are understood.
 * The rest is for the CLIs, and the user sees it as it is.
 */
export function readFront(text: string): SkillFront {
  const lines = text.replace(/^\ufeff/, "").split(/\r?\n/), end = lines.findIndex((line, index) => index > 0 && /^---[ \t]*$/.test(line));
  if (!/^---[ \t]*$/.test(lines[0]!) || end < 0) throw told(TypeError, "This SKILL.md does not start with its name and description between two lines of \"---\".");
  const fields = new Map<string, { first: string; more: string[]; line: number }>();
  let last: { first: string; more: string[]; line: number } | undefined;
  for (const [index, line] of lines.slice(1, end).entries()) {
    const found = /^([A-Za-z_][\w.-]*)[ \t]*:(?:[ \t]+(.*))?$/.exec(line);
    // Some readers of YAML begin a new line at these, and find a setting there that the user would not see.
    if (/[\r\x85\u2028\u2029]/.test(line)) throw unreadable(index + 2);
    // A list can stand right below its name.
    if (last && (/^[ \t]/.test(line) || !line || /^-\s/.test(line))) last.more.push(line);
    else if (/^[ \t]*(#|$)/.test(line)) continue;
    else if (!found || fields.has(found[1]!)) throw unreadable(index + 2);
    else fields.set(found[1]!, last = { first: (found[2] ?? "").trim(), more: [], line: index + 2 });
  }
  const read = (key: string) => { const field = fields.get(key); return field ? scalar(field.first, field.more, field.line) : { value: "", loose: false }; };
  const name = read("name"), description = read("description");
  if (!isSkillName(name.value))
    throw told(TypeError, "This skill has no name that every CLI takes. A name has small letters, digits and single hyphens, with 64 at most.");
  if (!description.value || description.value.length > TAKEN_WORDS) throw told(TypeError, "This skill needs a description, with {count} characters at most.", { count: TAKEN_WORDS });
  const others = [...fields].filter(([key]) => key !== "name" && key !== "description").map(([key, { first, more }]) => ({ name: key, value: visible([first, ...more].join("\n").trimEnd().replace(/^\n/, "")) }));
  return { name: name.value, description: visible(description.value), others, loose: name.loose || description.loose, long: description.value.length > MOST_WORDS };
}

/** Shows letters that hide. */
export const visible = (text: string) => text.replace(HIDDEN, (letter) => `‹U+${letter.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}›`);

const PROGRAMS = /\.(sh|bash|zsh|fish|ksh|csh|command|py|pyw|js|mjs|cjs|ts|mts|cts|jsx|tsx|rb|pl|php|lua|r|ps1|psm1|bat|cmd|com|scr|pif|msi|lnk|hta|wsf|vbs|vbe|jse|exe|dll|so|dylib|jar|wasm|applescript|scpt|swift|go|rs)$/i;
const isProgram = ({ path, executable, content }: SkillFile) =>
  executable || PROGRAMS.test(path) || content.subarray(0, 2).toString("latin1") === "#!" || /^(\x7fELF|MZ|\xca\xfe\xba\xbe|[\xce\xcf]\xfa\xed\xfe|\xfe\xed\xfa[\xce\xcf])/.test(content.subarray(0, 4).toString("latin1"));

export interface ShownFile {
  path: string;
  size: number;
  executable: boolean;
  /** It can be started. */
  program: boolean;
  /** Missing when it is no text, or too long to be shown here. */
  text?: string;
}

/** All that Solum can say about a skill. None of it says that a skill is safe. */
export interface SkillAbout {
  name: string;
  description: string;
  /** The whole SKILL.md. */
  text: string;
  /** More rights that it wants from a CLI. */
  rights: SkillFront["others"];
  others: SkillFront["others"];
  /** What Claude Code runs by itself as soon as the skill is used. */
  commands: string[];
  files: ShownFile[];
  /** Files with what looks like a key or a password. */
  secrets: string[];
  /** Addresses in its files. It can reach others too. */
  hosts: string[];
  /** Places that read like orders against the user. */
  orders: { file: string; words: string }[];
  hidden: boolean;
  loose: boolean;
  long: boolean;
  /** Files that make more of it than a skill, such as a plugin with hooks of its own. */
  more: string[];
  /** Skills inside this one, that some CLIs load too. */
  inner: string[];
  bytes: number;
  digest: string;
}

/** Each one once. It says when there are more. */
function once(all: string[]): string[] {
  const each = [...new Set(all)];
  return each.length > LISTED ? [...each.slice(0, LISTED), "…"] : each;
}
const short = (words: string) => (words.length > 500 ? `${words.slice(0, 500)}…` : words);

/** In pieces, since the patterns are not made for a text of many megabytes. */
function hasSecret(text: string): boolean {
  for (let at = 0; at < text.length; at += SKILL_LIMITS.text) { const piece = text.slice(at, at + SKILL_LIMITS.text); if (scrubSecrets(piece) !== piece) return true; }
  return false;
}

/** The computers in a text, as a browser would find them: not what stands in front of an "@", and other alphabets in their plain form. */
const hostsIn = (text: string) => [...new Set(text.match(/https?:\/\/[^\s"'`<>()\\]{1,300}/gi))].flatMap((address) => {
  try { return new URL(address.replace(/[.,;:!*]+$/, "")).host || []; } catch { return []; }
});

export function aboutSkill(files: SkillFile[]): SkillAbout {
  const main = files.find(({ path }) => path === SKILL_FILE), given = main && textOfFile(main.content);
  if (!main) throw told(TypeError, "There is no SKILL.md in this folder.");
  if (given === undefined) throw told(TypeError, "Solum cannot read this SKILL.md as text.");
  if (main.content.length > SKILL_LIMITS.text) throw told(TypeError, "This SKILL.md is too long to be read here, so Solum does not take it.");
  const kept = files.find(({ path }) => SECRET_FILE.test(path));
  if (kept) throw told(TypeError, "{file} is a file for secrets. Solum would copy it into its list and its backups, so it does not take this skill. Move the file out of the folder first.", { file: kept.path });
  const { name, description, others, loose, long } = readFront(given), isRight = (key: string) => /^(allowed[-_]tools|hooks)$/i.test(key);
  const texts = files.flatMap((file) => { const text = textOfFile(file.content); return text === undefined ? [] : [{ file: file.path, text }]; });
  let room = SHOWN_ALL;
  const shown = [...files].sort((one, other) => (one.path < other.path ? -1 : 1)).map((file): ShownFile => {
    const { path, executable, content } = file, text = path === SKILL_FILE || content.length > Math.min(room, SHOWN_FILE) ? undefined : textOfFile(content);
    if (text !== undefined) room -= content.length;
    return { path, size: content.length, executable, program: isProgram(file), ...(text !== undefined && { text: visible(text) }) };
  });
  return {
    name, description, text: visible(given.replace(/^\ufeff/, "")), rights: others.filter(({ name }) => isRight(name)), others: others.filter(({ name }) => !isRight(name)),
    // https://code.claude.com/docs/en/skills#inject-dynamic-context
    // Rather one too many than one too few, and from the whole file, because not every program ends its top at the same line.
    commands: once([/(?:^|\s)!`([^`]+)`/g, /```!([\s\S]*?)(?:```|$)/g].flatMap((form) => [...given.matchAll(form)].map(([, words]) => short(visible(words!.trim())))).filter(Boolean)),
    secrets: texts.filter(({ text }) => hasSecret(text)).map(({ file }) => file),
    files: shown, hosts: once(texts.flatMap(({ text }) => hostsIn(text)).sort()),
    // To run something is what many skills are for, so that alone says nothing.
    orders: texts.filter(({ text }) => text.length <= SKILL_LIMITS.text).flatMap(({ file, text }) => detectSuspiciousDirectives(text).matches.filter((words) => !/^(run|execute)\b/i.test(words)).map((words) => ({ file, words: visible(words).slice(0, 160) }))).slice(0, LISTED),
    hidden: texts.some(({ text }) => text.replace(/^\ufeff/, "").search(HIDDEN) >= 0), loose, long,
    more: files.map(({ path }) => path).filter((path) => /^(\.claude-plugin\/plugin\.json|agents\/openai\.ya?ml|\.mcp\.json)$|(^|\/)\.git(\/|$)/i.test(path)),
    inner: files.map(({ path }) => path).filter((path) => path !== SKILL_FILE && /(^|\/)skill\.md$/iu.test(path)),
    bytes: files.reduce((sum, { content }) => sum + content.length, 0), digest: digestOf(files),
  };
}

/** One line of a text that has changed. `null` stands for lines that are left out. */
export type DiffLine = readonly ["+" | "-" | " ", string] | null;
export interface FileDifference { path: string; change: "added" | "removed" | "changed"; /** Missing when it is no text, or too much. */ lines?: DiffLine[]; /** Whether it can be started now, when that has changed. */ executable?: boolean; /** A file for secrets. Its lines are left out. */ secret?: true }

const AROUND = 2, MOST_CELLS = 4_000_000, MOST_LINES = 2_000, MOST_FILES = 50;

/** What has to go and to come between two texts, with a little of what stays. */
export function diffLines(before: string, after: string): DiffLine[] | undefined {
  const [old, now] = [before, after].map((text) => (text ? text.split("\n") : [])) as [string[], string[]];
  let start = 0, end = 0;
  while (start < old.length && start < now.length && old[start] === now[start]) start++;
  while (end < old.length - start && end < now.length - start && old.at(-1 - end) === now.at(-1 - end)) end++;
  const a = old.slice(start, old.length - end), b = now.slice(start, now.length - end), width = b.length + 1;
  if ((a.length + 1) * width > MOST_CELLS) return undefined;
  // The longest text that both have in common, from each place on.
  const same = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) same[i * width + j] = a[i] === b[j] ? same[(i + 1) * width + j + 1]! + 1 : Math.max(same[(i + 1) * width + j]!, same[i * width + j + 1]!);
  const all: Exclude<DiffLine, null>[] = old.slice(0, start).map((line) => [" ", line]);
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (i < a.length && j < b.length && a[i] === b[j]) { all.push([" ", a[i]!]); i++; j++; }
    else if (j >= b.length || (i < a.length && same[(i + 1) * width + j]! >= same[i * width + j + 1]!)) all.push(["-", a[i++]!]);
    else all.push(["+", b[j++]!]);
  }
  all.push(...old.slice(old.length - end).map((line) => [" ", line] as const));
  const near = new Set(all.flatMap(([mark], at) => (mark === " " ? [] : Array.from({ length: 2 * AROUND + 1 }, (_, step) => at - AROUND + step))));
  const lines: DiffLine[] = [];
  for (const [at, line] of all.entries()) if (near.has(at)) lines.push([line[0], visible(line[1].replace(/\r$/, ""))]); else if (lines.at(-1) !== null) lines.push(null);
  return lines.length > MOST_LINES ? undefined : lines;
}

export function differences(before: SkillFile[], after: SkillFile[]): FileDifference[] {
  const old = new Map(before.map((file) => [file.path, file])), now = new Map(after.map((file) => [file.path, file]));
  let compared = 0;
  return [...new Set([...old.keys(), ...now.keys()])].sort().flatMap((path): FileDifference[] => {
    const one = old.get(path), other = now.get(path), isSame = !!one && !!other && one.content.equals(other.content), modes = HAS_MODES && !!other && (one?.executable ?? false) !== other.executable;
    if (isSame && !modes) return [];
    const [was, is] = [one, other].map((file) => (file ? file.content.length > SKILL_LIMITS.text ? undefined : textOfFile(file.content) : ""));
    const secret = SECRET_FILE.test(path), lines = isSame || secret || was === undefined || is === undefined || ++compared > MOST_FILES ? undefined : diffLines(was, is);
    return [{ path, change: !one ? "added" : !other ? "removed" : "changed", ...(lines && { lines }), ...(secret && { secret }), ...(modes && { executable: other!.executable }) }];
  });
}
