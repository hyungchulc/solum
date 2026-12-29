import { parseMcpEndpoint } from "../adapters/mcpClient.js";
import { scrubSecrets } from "../security/scrubSecrets.js";
import { told } from "../texts.js";

/** A secret by its names. Its value is never here: the CLIs read it from a variable of the user, and Solum keeps its own copy in the credential store. */
export interface SecretRef {
  /** The header of an address, or the variable that the program reads. */
  name: string;
  /** The variable of the user that holds it. */
  variable: string;
  /** In front of it in a header, such as "Bearer ". */
  prefix?: string;
}

/** An MCP server, as Solum keeps it for all CLIs. */
export interface ServerSpec {
  url?: string;
  command?: string[];
  /** Headers or variables that are no secret. */
  settings: Record<string, string>;
  secrets: SecretRef[];
}

/** Every CLI takes these. The ones with "_" are not offered for Gemini CLI. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/;
/** Claude Code keeps the first ones for itself, and in the file of OpenCode the others stand beside the servers. */
const RESERVED = new Set(["workspace", "claude-in-chrome", "computer-use", "anthropic-skills", "servers", "timeout"]);
const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;
const HEADER = /^[A-Za-z][A-Za-z0-9-]{0,99}$/;
const PREFIX = /^[A-Za-z][A-Za-z0-9-]{0,19} $/;
/** Letters that a person cannot see, or that turn the text around them. */
const HIDDEN = /[\0-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;
/** What one of the CLIs would put something else for, such as another secret of the user. */
const REFERENCE = /\$[A-Za-z_{(]|\{(?:env|file):|\{\{/;
const WINDOWS_REFERENCE = /%[A-Za-z_]\w*%/;
const HOLE = /^(?:.*=)?<[^<>]*>$/;

const SECRET_WORDS = new Set(["key", "apikey", "token", "secret", "password", "passwd", "pwd", "pass", "passphrase", "auth", "authorization", "credential", "credentials", "cookie", "pat", "jwt", "bearer", "session"]);
const PLAIN_ENDS = new Set(["file", "path", "url", "uri", "env", "name", "id", "dir", "type", "mode", "host", "port"]);

/** Whether a header, a variable or a flag is called like something that holds a secret. */
export function isSecretName(name: string): boolean {
  const words = name.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return words.some((word) => SECRET_WORDS.has(word)) && !PLAIN_ENDS.has(words.at(-1)!);
}

/** Long, with digits, and without a longer word in it. */
const isRandom = (word: string) => /^[\w+=.~-]{20,}$/.test(word) && (word.match(/\d/g)?.length ?? 0) > 2 && !/[a-z]{6}|[A-Z]{6}/.test(word) && new Set(word).size > 9;

/** A word of a command that others have written, or a part of an address. */
export const isSecretWord = (word: string) => scrubSecrets(word) !== word || word.split(/[\s/:@,;]+/).some(isRandom);

/** For a setting that others have written. It is careful, so it can take something for a secret that is none. */
export function looksSecret(name: string, value: string): boolean {
  // One long word with digits in it, that is no path and no address.
  return isSecretName(name) || isSecretWord(value) || scrubSecrets(`${name}=${value}`) !== `${name}=${value}` || (/^[^\s/\\]{16,}$/.test(value) && /\d/.test(value) && /[A-Za-z]/.test(value));
}

/** Whether a command seems to have a secret in it. Solum shows it as it is, and it would stand in the files of all CLIs. */
export function hasSecret(command: string[]): boolean {
  return command.some((word, index) => {
    const [, name, value] = /^-{0,2}([\w.-]+)=(.+)$/s.exec(word) ?? [], flag = command[index - 1];
    return scrubSecrets(word) !== word || (name !== undefined && value!.length > 5 && isSecretName(name)) || (flag?.startsWith("-") && !flag.includes("=") && !word.startsWith("-") && word.length > 7 && isSecretName(flag));
  });
}

export function addressHasSecret(url: string): boolean {
  const { searchParams, username, password } = new URL(url);
  return !!username || !!password || scrubSecrets(url) !== url || [...searchParams].some(([name, value]) => value && isSecretName(name));
}
/** Also a long part of the path that nobody has made up as a name. */
export const addressMayHaveSecret = (url: string) => addressHasSecret(url) || new URL(url).pathname.split("/").some(isRandom);

export const isReference = (text: string) => REFERENCE.test(text) || WINDOWS_REFERENCE.test(text);

/** For the token of an address. Some versions of Cursor pass on no variable that ends in "_TOKEN", "_KEY" or "_SECRET". */
export const variableFor = (server: string, header: string) =>
  `${server}_${/^authorization$/i.test(header) ? "" : `${header}_`}auth`.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^(?=\d)/, "_");

/** The words of a command as `splitCommand` reads them. */
export const joinCommand = (words: string[]) =>
  words.map((word) => (/^[^\s"']+$/.test(word) ? word : /["$`\\]/.test(word) ? `'${word.replace(/'/g, `'"'"'`)}'` : `"${word}"`)).join(" ");

function assertText(text: string, most: number): void {
  if (text.length > most) throw told(TypeError, "This is too long.");
  if (HIDDEN.test(text) || /\p{Surrogate}/u.test(text)) throw told(TypeError, "There are letters in this that cannot be seen. Write it anew.");
}

export function checkedName(name: string): string {
  if (!NAME.test(name) || RESERVED.has(name)) throw told(TypeError, "Give it a name of letters, digits and hyphens, with 63 at most, that is not one of those that the CLIs keep for themselves.");
  return name;
}

/** Refuses what a CLI would read in another way than the user has seen it. */
export function checkedSpec({ url, command, settings, secrets }: ServerSpec): ServerSpec {
  if ((url === undefined) === (command === undefined)) throw new TypeError("Give either url or command.");
  if (url !== undefined) {
    assertText(url, 2000);
    if (/[{}<>]/.test(decodeURIComponentSafe(url))) throw told(TypeError, "Fill in what stands between < > or { } first.");
    // Addresses have "%" in them for other reasons.
    if (REFERENCE.test(url)) throw told(TypeError, "Write it without a variable like $NAME, because every CLI reads that in another way. Add a secret for it instead.");
    const { href, protocol, hostname } = parseMcpEndpoint(url);
    if (addressHasSecret(href)) throw told(TypeError, "There seems to be a secret in this. Take it out and add it as a secret, because Solum shows the rest and writes it into the files of the CLIs.");
    if (secrets.length && protocol !== "https:" && !/^(localhost|127(\.\d+){3}|\[::1\])$/.test(hostname)) throw told(TypeError, "A secret goes only to an address with https, or to this computer.");
    url = href;
  } else {
    if (!command![0]) throw told(TypeError, "Write the program that starts the server.");
    if (command!.length > 200) throw told(TypeError, "This is too long.");
    for (const word of command!) assertText(word, 4000);
    if (command!.some((word) => HOLE.test(word))) throw told(TypeError, "Fill in what stands between < > or { } first.");
    if (command!.some(isReference)) throw told(TypeError, "Write it without a variable like $NAME, because every CLI reads that in another way. Add a secret for it instead.");
    if (hasSecret(command!)) throw told(TypeError, "There seems to be a secret in this. Take it out and add it as a secret, because Solum shows the rest and writes it into the files of the CLIs.");
  }
  const names = [...Object.keys(settings), ...secrets.map(({ name }) => name)], known = url === undefined ? VARIABLE : HEADER;
  if (names.length > 50) throw told(TypeError, "This is too long.");
  for (const name of names) if (!known.test(name) || name === "__proto__") throw told(TypeError, "Solum does not take the name \"{name}\" here.", { name: name.slice(0, 100) });
  // The names of headers are the same in capitals.
  if (new Set(names.map((name) => (url === undefined ? name : name.toLowerCase()))).size < names.length) throw told(TypeError, "Two of the settings have the same name.");
  for (const [name, value] of Object.entries(settings)) {
    assertText(value, 4000);
    if (isReference(value)) throw told(TypeError, "Write it without a variable like $NAME, because every CLI reads that in another way. Add a secret for it instead.");
    if (isSecretName(name) || scrubSecrets(value) !== value) throw told(TypeError, "\"{name}\" looks like a secret. Mark it as one, so that its value is not written into any file.", { name });
  }
  for (const { variable, prefix } of secrets) {
    if (!VARIABLE.test(variable)) throw told(TypeError, "\"{name}\" cannot be the name of a variable.", { name: variable.slice(0, 100) });
    if (prefix !== undefined && (url === undefined || !PREFIX.test(prefix))) throw new TypeError("prefix must be a word and a space, for a header.");
  }
  return {
    ...(url === undefined ? { command: [...command!] } : { url }), settings: { ...settings },
    secrets: secrets.map(({ name, variable, prefix }) => ({ name, variable, ...(prefix && { prefix }) })),
  };
}

function decodeURIComponentSafe(text: string): string {
  try { return decodeURIComponent(text); } catch { return text; }
}

export const samePlace = (one: Pick<ServerSpec, "url" | "command">, other: Pick<ServerSpec, "url" | "command">) =>
  one.url !== undefined ? one.url === other.url : other.command !== undefined && JSON.stringify(one.command) === JSON.stringify(other.command);
