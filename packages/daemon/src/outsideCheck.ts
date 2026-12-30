import { Resolver } from "node:dns/promises";
import https from "node:https";
import { BlockList, isIPv6 } from "node:net";

/** "answered" is the refusal that everybody gets, so it alone does not say whose it is. */
export type OutsideAnswer = "answered" | "other" | "not_public" | "no_answer" | "certificate" | "no_dns";
export type OutsideResult = Exclude<OutsideAnswer, "answered"> | "reaches";

export interface OutsideNetwork {
  /** The addresses that the name has in public. */
  resolve?: (name: string) => Promise<string[]>;
  /** Where to connect to for one of them. */
  dial?: (address: string, port: number) => { host: string; port: number };
  ca?: string;
  /** For one address, and for everything. */
  eachMs?: number; allMs?: number;
}

/** Of Cloudflare and Google. */
const PUBLIC_DNS = ["1.1.1.1", "8.8.8.8"];
const MOST = 4;

/** Everything that no computer elsewhere can reach, also the addresses inside a tailnet (100.64.0.0/10). */
const notPublic = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]] as const) notPublic.addSubnet(net, bits);
const publicV6 = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");
for (const [net, bits] of [["2001:db8::", 32], ["2002::", 16]] as const) notPublic.addSubnet(net, bits, "ipv6");
const isPublic = (address: string) => isIPv6(address) ? publicV6.check(address, "ipv6") && !notPublic.check(address, "ipv6") : !notPublic.check(address);

/**
 * Asks as an agent in the cloud would. The resolver of this computer is not used: for a name of Tailscale it gives the address inside the
 * tailnet, which works without any public one. Follows nothing, and reads no more than the status.
 */
export async function askFromOutside(address: string, bearer: string, { resolve = askPublicDns, dial = (host, port) => ({ host, port }), ca, eachMs = 6_000, allMs = 20_000 }: OutsideNetwork = {}): Promise<OutsideAnswer> {
  const url = new URL(address), all = AbortSignal.timeout(allMs);
  let found: string[];
  try { found = (await Promise.race([resolve(url.hostname), new Promise<never>((_, reject) => all.addEventListener("abort", () => reject(new Error("late")), { once: true }))])).filter(isPublic); }
  catch { return "no_dns"; }
  if (!found.length) return "not_public";
  let result: OutsideAnswer = "no_answer";
  for (const ip of found.slice(0, MOST)) {
    if (all.aborted) break;
    const answer = await request(url, bearer, dial(ip, Number(url.port) || 443), ca, AbortSignal.any([all, AbortSignal.timeout(eachMs)]));
    if (answer === "answered" || answer === "other") return answer;
    if (answer === "certificate") result = answer;
  }
  return result;
}

function request(url: URL, bearer: string, { host, port }: { host: string; port: number }, ca: string | undefined, signal: AbortSignal): Promise<OutsideAnswer> {
  return new Promise((resolve) => {
    const req = https.request({
      host, port, servername: url.hostname, method: "GET", path: url.pathname, agent: false, rejectUnauthorized: true, ca, signal, maxHeaderSize: 16_384,
      headers: { Host: url.host, Authorization: `Bearer ${bearer}`, Accept: "application/json" },
    }, (res) => { resolve(res.statusCode === 401 ? "answered" : "other"); res.destroy(); });
    req.on("error", (error: NodeJS.ErrnoException) => resolve(/CERT|SIGNATURE|ISSUER|SSL|TLS|EPROTO/.test(error.code ?? "") ? "certificate" : /^HPE_/.test(error.code ?? "") ? "other" : "no_answer"));
    req.end();
  });
}

/** Empty when nobody knows the name yet. Throws when the servers themselves cannot be asked. */
async function askPublicDns(name: string): Promise<string[]> {
  const resolver = new Resolver({ timeout: 3_000, tries: 2 });
  resolver.setServers(PUBLIC_DNS);
  const [v4, v6] = await Promise.allSettled([resolver.resolve4(name), resolver.resolve6(name)]), found = [v4, v6].flatMap((one) => one.status === "fulfilled" ? one.value : []);
  if (found.length) return found;
  const unknown = [v4, v6].every((one) => one.status === "rejected" && ["ENOTFOUND", "ENODATA"].includes((one.reason as NodeJS.ErrnoException).code ?? ""));
  if (!unknown) throw new Error("The public name servers could not be asked.");
  return [];
}
