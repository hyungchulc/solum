import { execFile } from "node:child_process";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { BlockList, isIPv4 } from "node:net";
import os from "node:os";
import path from "node:path";

/** A network with a router, in which this computer has a private address. */
export interface HomeNetwork {
  /** The address of this computer there. */
  address: string;
  /** Such as `192.168.1.0/24`. */
  subnet: string;
  router: string;
  /** The number of the router's network card, by which it differs from all others. Missing when the system does not say it. */
  card?: string;
}
interface Gateway { router: string; /** The interface by its name, or by the address that this computer has there. */ by: string }
type Interfaces = NodeJS.Dict<os.NetworkInterfaceInfo[]>;

const PRIVATE = new BlockList();
for (const [net, bits] of [["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16]] as const) PRIVATE.addSubnet(net, bits);
const numberOf = (address: string) => address.split(".").reduce((all, part) => all * 256 + Number(part), 0);

/** Whether the address is one of this network. */
export function isWithin(subnet: string, address = ""): boolean {
  const [net, bits] = subnet.split("/"), size = 2 ** (32 - Number(bits)), plain = address.replace(/^::ffff:/i, "");
  return isIPv4(plain) && Math.floor(numberOf(plain) / size) === Math.floor(numberOf(net!) / size);
}

/**
 * The networks where a door may be: this computer has a private IPv4 address there, and goes out through a router in it. So a public
 * address is never one, nor is that of Tailscale or of a container, nor of a VPN that has no router of its own.
 */
export function homeNetworks(interfaces: Interfaces, gateways: readonly Gateway[], cards: ReadonlyMap<string, string>): HomeNetwork[] {
  const found = gateways.flatMap(({ router, by }) => Object.entries(interfaces).flatMap(([name, all]) => (all ?? []).flatMap(({ family, address, cidr, internal }): HomeNetwork[] => {
    if (family !== "IPv4" || internal || !cidr || (by !== name && by !== address) || !PRIVATE.check(address) || router === address || !isWithin(cidr, router)) return [];
    const bits = Number(cidr.split("/")[1]), size = 2 ** (32 - bits), net = Math.floor(numberOf(address) / size) * size, card = cards.get(router);
    return [{ address, subnet: `${[24, 16, 8, 0].map((shift) => Math.floor(net / 2 ** shift) % 256).join(".")}/${bits}`, router, ...(card && { card }) }];
  })));
  return [...new Map(found.map((one) => [one.address, one])).values()].sort((a, b) => (a.address < b.address ? -1 : 1));
}

/** `/proc/net/route`: numbers in hex, the last byte first. */
export function linuxGateways(text: string): Gateway[] {
  return text.split("\n").slice(1).flatMap((line) => {
    const [by, to, gateway, , , , , mask] = line.trim().split(/\s+/);
    return by && to === "00000000" && mask === "00000000" && /^[0-9A-F]{8}$/i.test(gateway ?? "") && gateway !== "00000000" ? [{ by, router: gateway!.match(/../g)!.reverse().map((part) => parseInt(part, 16)).join(".") }] : [];
  });
}
/** `netstat -rn -f inet` of macOS. It has one line for each interface with a way out, also beside a VPN. */
export const macGateways = (text: string): Gateway[] => [...text.matchAll(/^default\s+(\d+\.\d+\.\d+\.\d+)\s+\S+\s+(\S+)/gm)].map(([, router, by]) => ({ router: router!, by: by! }));
/** `route print -4` of Windows. Its words are in the language of the system, and its numbers are not. */
export const windowsGateways = (text: string): Gateway[] => [...text.matchAll(/^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\d+\.\d+\.\d+\.\d+)\s+(\d+\.\d+\.\d+\.\d+)\s/gm)].map(([, router, by]) => ({ router: router!, by: by! }));

/** The network cards by their addresses, from `/proc/net/arp` or `arp` of macOS or Windows. An address without an answer has none there. */
export function cardsIn(text: string): Map<string, string> {
  const cards = new Map<string, string>();
  for (const line of text.split("\n")) {
    const address = /(?<![\d.])\d+\.\d+\.\d+\.\d+(?![\d.])/.exec(line)?.[0], card = /(?<![\w:-])[0-9a-f]{1,2}(?:[:-][0-9a-f]{1,2}){5}(?![\w:-])/i.exec(line)?.[0].toLowerCase().split(/[:-]/).map((part) => part.padStart(2, "0")).join(":");
    if (address && card && !/^(00:){5}00$|^(ff:){5}ff$/.test(card)) cards.set(address, card);
  }
  return cards;
}

/** Fixed programs of the system, with fixed words and the address of the router. What one does not say in time is not known. */
const ask = (program: string, ...args: string[]) => new Promise<string>((resolve) => { execFile(program, args, { encoding: "utf8", timeout: 3_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, stdout) => resolve(error ? "" : stdout)); });
const read = (file: string) => readFile(file, "utf8").catch(() => "");

/** Where this computer is now. Needs no permission of the system, and sends nothing into a network. */
export async function lookAround(platform: NodeJS.Platform = process.platform): Promise<HomeNetwork[]> {
  const interfaces = os.networkInterfaces(), windows = (name: string) => path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32", name);
  const gateways = platform === "linux" ? linuxGateways(await read("/proc/net/route")) : platform === "darwin" ? macGateways(await ask("/usr/sbin/netstat", "-rn", "-f", "inet")) : platform === "win32" ? windowsGateways(await ask(windows("ROUTE.EXE"), "print", "-4")) : [];
  const routers = homeNetworks(interfaces, gateways, new Map()).map(({ router }) => router);
  if (!routers.length) return [];
  const cards = platform === "linux" ? await read("/proc/net/arp") : (await Promise.all([...new Set(routers)].map((router) => (platform === "darwin" ? ask("/usr/sbin/arp", "-n", router) : ask(windows("ARP.EXE"), "-a", router))))).join("\n");
  return homeNetworks(interfaces, gateways, cardsIn(cards));
}

/** What changes when the computer gets another address or goes to another network. Costs nothing, so it is looked at every few seconds. */
export const addressesNow = (): string => JSON.stringify(Object.entries(os.networkInterfaces()).flatMap(([name, all]) => (all ?? []).filter(({ family, internal }) => family === "IPv4" && !internal).map(({ cidr }) => [name, cidr])).sort());

/** Stands for one network. Nobody can read from it which one that is, without the salt. */
export const markOf = ({ subnet, router, card }: HomeNetwork, salt: string): string => createHmac("sha256", salt).update(JSON.stringify([subnet, router, card ?? null])).digest("base64url").slice(0, 22);
