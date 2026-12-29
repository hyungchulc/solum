import { CLI_IDS, EXTENSION_TARGETS, saidOf, splitCommand, type ExtensionRequest, type NewExtension, type SecretRef, type ServerDraft, type ServerSource, type ShownDraft } from "@solum/core";
import type { SolumContext } from "./app.js";
import { asObject, InputError, optBoolean, optEnum, optString, reqEnum, reqString, type Input } from "./validate.js";

const SOURCES = ["address", "command", "npm", "registry", "found"] as const;

export function listOf<T extends string>(input: Input, key: string, allowed: readonly T[]): T[] {
  const value = input[key];
  if (!Array.isArray(value) || !value.every((one): one is T => allowed.includes(one as T))) throw new InputError(`${key} must be a list of: ${allowed.join(", ")}.`);
  return [...new Set(value)];
}

export function textsOf(value: unknown, label: string): Record<string, string> {
  const given = asObject(value ?? {}, label);
  if (!Object.values(given).every((text) => typeof text === "string")) throw new InputError(`${label} must be texts.`);
  return given as Record<string, string>;
}

function secretsOf(value: unknown = []): SecretRef[] {
  if (!Array.isArray(value)) throw new InputError("secrets must be a list.");
  return value.map((one) => {
    const secret = asObject(one, "secret"), prefix = optString(secret, "prefix");
    // Its value belongs next to the request, so that it can be neither shown nor kept with it.
    if (Object.keys(secret).some((key) => !["name", "variable", "prefix"].includes(key))) throw new InputError("A secret has only name, variable and prefix here.");
    return { name: reqString(secret, "name"), variable: reqString(secret, "variable"), ...(prefix && { prefix }) };
  });
}

function serverOf(input: Input): NewExtension {
  const command = optString(input, "command"), url = optString(input, "url")?.trim(), source = asObject(input.source ?? {}, "source"), ref = optString(source, "ref"), version = optString(source, "version");
  return {
    name: reqString(input, "name"), title: optString(input, "title")?.trim() || undefined, ...(url !== undefined && { url }), ...(command !== undefined && { command: splitCommand(command) }),
    settings: textsOf(input.settings, "settings"), secrets: secretsOf(input.secrets),
    source: { type: optEnum(source, "type", SOURCES) ?? (url === undefined ? "command" : "address"), ...(ref && { ref }), ...(version && { version }) } satisfies ServerSource,
  };
}

export function requestOf(body: Input): ExtensionRequest {
  const request = asObject(body.request, "request"), action = reqEnum(request, "action", ["install", "write", "remove"]);
  if (action === "install") return { action, server: serverOf(asObject(request.server, "server")), targets: listOf(request, "targets", EXTENSION_TARGETS) };
  const id = reqString(request, "id");
  if (action === "remove" && request.targets === undefined) return { action, id };
  return { action, id, targets: listOf(request, "targets", EXTENSION_TARGETS) };
}

const shown = ({ problem, ...draft }: ServerDraft): ShownDraft => ({ ...draft, ...(problem && { problem: saidOf(problem) }) });

export async function searchServers({ serverSources }: SolumContext, query: Input, signal: AbortSignal): Promise<{ drafts: ShownDraft[] }> {
  return { drafts: (await serverSources.search(reqString(query, "q"), signal)).map(shown) };
}

export async function resolveServer({ serverSources }: SolumContext, body: Input, signal: AbortSignal): Promise<{ draft: ShownDraft }> {
  return { draft: shown(await serverSources.resolve(reqString(body, "text"), signal)) };
}

export async function applyExtension({ extensions }: SolumContext, body: Input) {
  const { results } = await extensions.apply(requestOf(body), reqString(body, "digest"), textsOf(body.values, "values"));
  return { results, state: await extensions.state() };
}

/** What the log says about it. Never a value of a secret, because the request has none. */
export async function wordsFor({ extensions }: SolumContext, request: ExtensionRequest): Promise<string> {
  const { name, url, command, changes } = await extensions.preview(request);
  const places = changes.filter(({ change, problem }) => change !== "none" && !problem).map(({ label }) => label).join(", ") || "no place";
  return request.action === "remove" ? `remove the MCP server ${name} from ${places}` : `write the MCP server ${name} (${url ?? command}) into ${places}`;
}

export async function takeServer({ extensions }: SolumContext, body: Input) {
  const id = await extensions.take(reqEnum(body, "cli", CLI_IDS), reqString(body, "name"), optString(body, "as") ?? reqString(body, "name"));
  return { id, state: await extensions.state() };
}

export async function chooseClis({ extensions }: SolumContext, body: Input) {
  const sync = optBoolean(body, "sync");
  extensions.choose({ ...(sync !== undefined && { sync }), ...(body.out !== undefined && { out: listOf(body, "out", CLI_IDS) }) });
  return { state: await extensions.state() };
}
