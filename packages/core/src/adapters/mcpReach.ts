import { lookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { told } from "../texts.js";

/** A server that did not do its part. The message is for the user. What was asked for has not happened. */
export class McpError extends Error {}

const MAX_BYTES = 256_000;
const ANSWER_MS = 15_000;

/** On this computer. */
export const isHere = ({ hostname }: URL) => /^(localhost|127(\.\d+){3}|\[::1\])$/.test(hostname);

/** Everything in IPv4 that is not one place on the internet. */
const closed = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) closed.addSubnet(net, bits, "ipv4");
/** In IPv6 only this part is for the internet, without what tunnels to an IPv4 address or is for examples. */
const open6 = new BlockList(), closed6 = new BlockList();
open6.addSubnet("2000::", 3, "ipv6");
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) closed6.addSubnet(net, bits, "ipv6");

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !closed.check(address, "ipv4");
  return family === 6 && open6.check(address, "ipv6") && !closed6.check(address, "ipv6");
}

const notThere = (host: string) => told(McpError, "{host} is on this computer or in a private network. Solum does not go there for a server that is somewhere else.", { host });

/** The addresses that are used are the ones that were looked at, so a name cannot lead somewhere else a moment later. */
const publicOnly: LookupFunction = (name, options, done) => lookup(name, { ...options, all: true }, (error, found) => {
  if (error) return done(error, []);
  if (!found.length || !found.every(({ address }) => isPublicAddress(address))) return done(notThere(name), []);
  if (options.all) done(null, found); else done(null, found[0]!.address, found[0]!.family);
});

/**
 * An address that somebody else has named, such as the metadata of a server. Only https, or this computer when the server
 * is there too (`local`). A server somewhere else cannot send Solum to this computer or into the network of the user.
 */
export function namedAddress(raw: unknown, local: boolean, longest = 2000): URL {
  const url = typeof raw === "string" && raw.length <= longest && URL.canParse(raw) ? new URL(raw) : undefined;
  if (!url || url.username || url.password || url.hash) throw told(McpError, "The server named an address that Solum cannot use.");
  const ip = url.hostname.replace(/^\[|\]$/g, "");
  if (!local && (isHere(url) || (isIP(ip) && !isPublicAddress(ip)))) throw notThere(url.host);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isHere(url))) throw told(McpError, "{host} was named without https, so Solum does not go there.", { host: url.host || url.protocol });
  return url;
}

export interface Reached { status: number; text: string; bytes?: Buffer; headers: http.IncomingHttpHeaders }

/** One request to such an address. A redirect is an answer like any other and is not followed. */
export async function reach(url: URL, { form, json, xml, text, method, headers, local, signal, most = MAX_BYTES, within = ANSWER_MS, longest, raw, take, large, late: slow }: {
  /** Any of these makes it a POST, unless there is a `method`. */
  form?: URLSearchParams; json?: object; xml?: string; text?: { type: string; body: string }; method?: string; headers?: Record<string, string>; local: boolean; signal?: AbortSignal;
  /** How many bytes and milliseconds an answer can take. */
  most?: number; within?: number;
  /** How long the address can be. One that is signed for a download is longer than others. */
  longest?: number;
  /** The answer is a file, so it comes as `bytes` and not as text. */
  raw?: boolean;
  /** Gets a good answer (2xx) piece by piece as it comes, and `text` is empty then. When this throws, the request ends with that. */
  take?: (piece: Buffer) => void;
  /** What is said of an answer that is over `most` or `within`, in place of the general words. */
  large?: () => Error; late?: () => Error;
}): Promise<Reached> {
  namedAddress(url.href, local, longest);
  const late = AbortSignal.timeout(within), body = form ? form.toString() : xml ?? text?.body ?? (json && JSON.stringify(json));
  try {
    return await new Promise<Reached>((resolve, reject) => {
      const request = (url.protocol === "https:" ? https : http).request(url, {
        method: method ?? (body === undefined ? "GET" : "POST"), signal: signal ? AbortSignal.any([signal, late]) : late,
        // No connection of somebody else is used again, because where that one goes was not looked at.
        agent: false, ...(!local && { lookup: publicOnly }),
        headers: { Accept: "application/json", ...headers, ...(body !== undefined && { "Content-Type": form ? "application/x-www-form-urlencoded" : xml ? "application/xml; charset=utf-8" : text ? text.type : "application/json", "Content-Length": Buffer.byteLength(body) }) },
      }, (response) => {
        const chunks: Buffer[] = [], status = response.statusCode ?? 0, tooLarge = () => large?.() ?? told(McpError, "The server's answer is too large.");
        let size = 0, over = false;
        // Its end can be on the way already, and would make a short answer of it.
        const end = (error: Error) => { over = true; reject(error); request.destroy(error); };
        response.on("error", reject);
        if (take && (status < 200 || status > 299)) {
          // Nobody reads what it says beside its status, so it is not waited for.
          resolve({ status, text: "", headers: response.headers });
          request.destroy();
          return;
        }
        if (take && Number(response.headers["content-length"]) > most) return end(tooLarge());
        response.on("data", (chunk: Buffer) => {
          if (over) return;
          size += chunk.byteLength;
          if (size > most) end(tooLarge());
          else if (!take) chunks.push(chunk);
          else try { take(chunk); } catch (error) { end(error as Error); }
        });
        response.on("end", () => {
          const bytes = Buffer.concat(chunks), { headers } = response;
          resolve(raw ? { status, text: "", bytes, headers } : { status, text: bytes.toString("utf8"), headers });
        });
      });
      request.on("error", reject);
      request.end(body);
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (slow && late.aborted) throw slow();
    throw error instanceof McpError ? error : told(McpError, "Could not reach {host}.", { host: url.host });
  }
}
