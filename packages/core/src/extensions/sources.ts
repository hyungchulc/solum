import { told } from "../texts.js";
import { checkedName, HIDDEN, isSecretName, joinCommand, PACKAGE, variableFor } from "./server.js";

/** A place that Solum looks servers up in did not answer as it should. The message is for the user. */
export class SourceError extends Error {}

/** Where an entry of the catalog comes from. */
export interface ServerSource {
  type: "address" | "command" | "npm" | "registry" | "found";
  /** The name there, or the CLI in which it was found. */
  ref?: string;
  version?: string;
}

/** One thing that a server wants to know. */
export interface WantedSetting {
  name: string;
  secret: boolean;
  required: boolean;
  description?: string;
  value?: string;
  /** For a secret. */
  variable?: string;
  prefix?: string;
}

/** What could be installed. The user can change all of it before anything is planned. */
export interface ServerDraft {
  name: string;
  title: string;
  description?: string;
  /** Where its code is. */
  repository?: string;
  source: ServerSource;
  url?: string;
  /** As one writes it in a terminal. Places in < > are for the user to fill in. */
  command?: string;
  settings: WantedSetting[];
  /** Why there is no address and no command. */
  problem?: Error;
  /** The registry says that it should not be used any more. */
  deprecated?: true;
}

export interface SourcePlaces { registry: string; npm: string }
export const OFFICIAL_PLACES: SourcePlaces = { registry: "https://registry.modelcontextprotocol.io", npm: "https://registry.npmjs.org" };

const ANSWER_MS = 15_000;
const LARGEST = 4 * 1024 * 1024;
const FOUND = 20;
const SHORTEST_SEARCH = 3;

type Json = Record<string, unknown>;
const objectOf = (value: unknown): Json => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {});
const listOf = (value: unknown): Json[] => (Array.isArray(value) ? value.slice(0, 50).map(objectOf) : []);
/** Others have written it, so it comes without letters that cannot be seen, and not longer than needed. */
const textOf = (value: unknown, most = 300): string | undefined =>
  typeof value === "string" ? value.replace(new RegExp(`${HIDDEN.source}+`, "gu"), " ").trim().slice(0, most) || undefined : undefined;
const webAddress = (value: unknown) => { const text = textOf(value, 500); return text && URL.canParse(text) && /^https?:$/.test(new URL(text).protocol) ? text : undefined; };

/** `mcp.example.com`, `@owner/some-server` and `io.github.owner/some-server` as a name that every CLI takes. */
export function nameFrom(text: string): string {
  const last = text.split("/").filter(Boolean).at(-1) ?? "", name = last.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 63).replace(/-+$/, "");
  try { return checkedName(name); } catch { return "server"; }
}
const nameOfHost = (host: string) => nameFrom(host.replace(/^(mcp|api|www)\./, "").split(".")[0]!);

async function getJson(address: string, what: string, signal?: AbortSignal): Promise<{ status: number; body: Json }> {
  const late = AbortSignal.timeout(ANSWER_MS);
  try {
    const answer = await fetch(address, { headers: { Accept: "application/json" }, redirect: "error", signal: signal ? AbortSignal.any([signal, late]) : late });
    if (!answer.ok) { void answer.body?.cancel(); return { status: answer.status, body: {} }; }
    const parts: Uint8Array[] = [], reader = answer.body!.getReader();
    for (let size = 0; ;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > LARGEST) {
        void reader.cancel();
        throw told(SourceError, "{place} sent more than Solum takes.", { place: what });
      }
      parts.push(value);
    }
    return { status: answer.status, body: objectOf(JSON.parse(Buffer.concat(parts).toString("utf8"))) };
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof SourceError) throw error;
    throw told(SourceError, "{place} cannot be reached, or it gave no answer that Solum can read.", { place: what });
  }
}
const said = (what: string, status: number) => told(SourceError, "{place} answered with error {status}.", { place: what, status });

/** `{part}` in a text of the registry stands for something that the user has to give. */
const hasPart = (text: string) => /\{\w[\w -]*\}/.test(text);

function wanted(input: Json, server: string, isHeader: boolean): WantedSetting | undefined {
  const name = textOf(input.name, 100);
  if (!name) return undefined;
  const value = textOf(input.value ?? input.default, 1000), secret = input.isSecret === true || isSecretName(name) || listOf(Object.values(objectOf(input.variables))).some(({ isSecret }) => isSecret === true);
  const prefix = isHeader && secret ? /^([A-Za-z][\w-]{0,19} )\{\w[\w -]*\}$/.exec(value ?? "")?.[1] ?? (/^authorization$/i.test(name) && !value ? "Bearer " : undefined) : undefined;
  const description = textOf(input.description);
  return {
    name, secret, required: input.isRequired === true || (value !== undefined && hasPart(value)), ...(description && { description }),
    ...(secret ? { variable: isHeader ? variableFor(server, name) : name } : value && !hasPart(value) && { value }), ...(prefix && { prefix }),
  };
}

/** What is not required and has no value is left out. The user can write it into the command. */
function wordsOf(list: unknown): string[] {
  return listOf(list).flatMap((input) => {
    const name = textOf(input.name, 200), given = textOf(input.value ?? input.default, 1000), hint = (textOf(input.valueHint, 100) ?? name ?? "value").replace(/^-+|[<>]/g, "");
    const value = given === undefined ? input.isRequired === true ? `<${hint}>` : undefined : hasPart(given) ? `<${given.replace(/[<>{}]/g, "")}>` : given;
    if (value === undefined) return [];
    return input.type === "named" ? (name ? [name, value] : []) : [value];
  });
}

/** What starts a package. Only for the kinds whose program is known to take exactly this. */
function commandFor(entry: Json): string[] | undefined {
  const id = textOf(entry.identifier, 300), version = textOf(entry.version, 100), base = textOf(entry.registryBaseUrl, 300)?.replace(/\/+$/, "");
  if (!id || PACKAGE.exec(id)?.[1] !== id || (version && !/^[\w.+-]+$/.test(version)) || objectOf(entry.transport).type !== "stdio") return undefined;
  const runtime = wordsOf(entry.runtimeArguments), given = wordsOf(entry.packageArguments), exact = version ? `${id}@${version}` : id;
  if (entry.registryType === "npm" && (!base || base === "https://registry.npmjs.org")) return ["npx", "-y", ...runtime.filter((word) => word !== "-y" && word !== "--yes"), exact, ...given];
  if (entry.registryType === "pypi" && !id.includes("/") && (!base || base === "https://pypi.org")) return ["uvx", ...runtime, exact, ...given];
  return undefined;
}

const isPublic = (address: string) => /^https:\/\//.test(address);

/** One answer of the registry as something to install. An address comes before a program, because it runs nothing here. */
export function draftOf(entry: Json): ServerDraft | undefined {
  const server = objectOf(entry.server), ref = textOf(server.name, 200);
  if (!ref) return undefined;
  const official = objectOf(objectOf(entry._meta)["io.modelcontextprotocol.registry/official"]);
  if (official.status === "deleted") return undefined;
  const name = nameFrom(ref), description = textOf(server.description), version = textOf(server.version, 100), repository = webAddress(objectOf(server.repository).url);
  const draft: ServerDraft = {
    name, title: textOf(server.title, 80) ?? ref, ...(description && { description }), ...(repository && { repository }),
    source: { type: "registry", ref, ...(version && { version }) }, settings: [], ...(official.status === "deprecated" && { deprecated: true as const }),
  };
  const settings = (list: unknown, isHeader: boolean) => listOf(list).flatMap((input) => wanted(input, name, isHeader) ?? []);
  const remote = listOf(server.remotes).find(({ type, url }) => type === "streamable-http" && isPublic(textOf(url, 2000) ?? ""));
  if (remote) return { ...draft, url: textOf(remote.url, 2000)!, settings: settings(remote.headers, true) };
  for (const item of listOf(server.packages)) {
    const command = commandFor(item);
    if (command) return { ...draft, command: joinCommand(command), settings: settings(item.environmentVariables, false) };
  }
  return { ...draft, problem: told(SourceError, "Solum cannot make a command out of what the registry says about it. Look at its own page, and write its command or address yourself.") };
}

const REGISTRY = "The MCP Registry", NPM = "The npm registry";

/** Looks servers up. It sends the words of the search or the name of a package there, and nothing else. */
export class ServerSources {
  constructor(private readonly places: SourcePlaces = OFFICIAL_PLACES) {}

  async search(words: string, signal?: AbortSignal): Promise<ServerDraft[]> {
    const search = words.trim().slice(0, 200);
    if (search.length < SHORTEST_SEARCH) throw told(TypeError, "Write at least {count} letters.", { count: SHORTEST_SEARCH });
    const query = new URLSearchParams({ search, version: "latest", limit: String(FOUND) });
    const { status, body } = await getJson(`${this.places.registry}/v0.1/servers?${query}`, REGISTRY, signal);
    if (status !== 200) throw said(REGISTRY, status);
    return listOf(body.servers).flatMap((entry) => draftOf(entry) ?? []);
  }

  /** What the user has pasted: an address, a package, a page of GitHub, npm or the registry, or a command. */
  async resolve(given: string, signal?: AbortSignal): Promise<ServerDraft> {
    const text = given.trim();
    if (!text || text.length > 4000) throw told(TypeError, "Paste an address, the name of a package or a command.");
    if (/^https?:\/\//i.test(text) && URL.canParse(text)) {
      const url = new URL(text), path = url.pathname.split("/").filter(Boolean).map((part) => { try { return decodeURIComponent(part); } catch { return part; } });
      if (url.host === "github.com" && path.length > 1) return this.fromGitHub(path[0]!, path[1]!.replace(/\.git$/, ""), signal);
      if (/^(www\.)?npmjs\.com$/.test(url.host) && path[0] === "package" && path[1]) {
        const scoped = path[1].startsWith("@") ? 1 : 0, version = path[2 + scoped] === "v" ? path[3 + scoped] : undefined;
        return this.fromNpm(path.slice(1, 2 + scoped).join("/"), version, signal);
      }
      if (url.host === new URL(this.places.registry).host && path.includes("servers")) return this.fromRegistry(path[path.indexOf("servers") + 1] ?? "", signal);
      return { name: nameOfHost(url.hostname), title: url.hostname, source: { type: "address" }, url: text, settings: [] };
    }
    const [, name, version] = PACKAGE.exec(text.replace(/^npm:/i, "")) ?? [];
    if (name) return this.fromNpm(name, version, signal);
    if (/^[a-z0-9.-]+\/[\w.-]+$/i.test(text)) return this.fromRegistry(text, signal);
    const program = text.split(/\s+/).filter((word) => !word.startsWith("-") && !/^(npx|uvx|node|python3?|docker|run|env|bunx)$/.test(word) && !word.includes("="))[0] ?? "";
    return { name: nameFrom(program.replace(/(?!^)@.*$/, "")), title: nameFrom(program.replace(/(?!^)@.*$/, "")), source: { type: "command" }, command: text, settings: [] };
  }

  private async fromRegistry(ref: string, signal?: AbortSignal): Promise<ServerDraft> {
    const { status, body } = await getJson(`${this.places.registry}/v0.1/servers/${encodeURIComponent(ref)}/versions/latest`, REGISTRY, signal), draft = status === 200 ? draftOf(body) : undefined;
    if (draft) return draft;
    throw status === 200 || status === 404 ? told(TypeError, "{place} knows nothing by the name {name}.", { place: REGISTRY, name: ref }) : said(REGISTRY, status);
  }

  /** A page of GitHub does not say in a fixed way how its server is started. The registry does for the ones that are listed there. */
  private async fromGitHub(owner: string, repository: string, signal?: AbortSignal): Promise<ServerDraft> {
    const page = `https://github.com/${owner}/${repository}`, same = (address = "") => address.replace(/\.git$|\/+$/g, "").toLowerCase() === page.toLowerCase();
    const found = repository.length < SHORTEST_SEARCH ? [] : (await this.search(repository, signal)).filter((draft) => same(draft.repository));
    // Anybody can name this page in an entry. Only its owner has this name in the registry.
    const own = found.filter(({ source }) => source.ref?.toLowerCase().startsWith(`io.github.${owner.toLowerCase()}/`));
    if (own.length === 1) return own[0]!;
    return {
      name: nameFrom(repository), title: `${owner}/${repository}`.slice(0, 80), repository: page, source: { type: "command", ref: page }, settings: [],
      problem: found.length ? told(SourceError, "The registry has servers that name this page, which anybody can do. Search for its name, look at who has listed it, and choose one.")
        : told(SourceError, "GitHub does not say in a fixed way how this server is started, and the registry does not list it. Copy its command or its address from the README."),
    };
  }

  private async fromNpm(name: string, version = "latest", signal?: AbortSignal): Promise<ServerDraft> {
    const { status, body } = await getJson(`${this.places.npm}/${name.replace("/", "%2F")}/${encodeURIComponent(version)}`, NPM, signal);
    if (status === 404) throw told(TypeError, "{place} knows nothing by the name {name}.", { place: NPM, name: version === "latest" ? name : `${name}@${version}` });
    const exact = textOf(body.version, 100);
    if (status !== 200 || !exact || body.name !== name || !/^[\w.+-]+$/.test(exact)) throw said(NPM, status);
    const short = name.split("/").at(-1)!, programs = typeof body.bin === "string" ? [short] : Object.keys(objectOf(body.bin)), description = textOf(body.description), repository = webAddress(textOf(objectOf(body.repository).url)?.replace(/^git\+/, "").replace(/\.git$/, ""));
    // With several programs, npx takes the one that is called like the package.
    const clear = programs.length === 1 || programs.includes(short);
    return {
      name: nameFrom(name), title: name, ...(description && { description }), ...(repository && { repository }), source: { type: "npm", ref: name, version: exact }, settings: [],
      ...(programs.length && { command: joinCommand(clear ? ["npx", "-y", `${name}@${exact}`] : ["npx", "-y", `--package=${name}@${exact}`, `<${programs.slice(0, 10).join(" | ")}>`]) }),
      ...(!programs.length && { problem: told(SourceError, "This package has no program that could be started.") }),
    };
  }
}
