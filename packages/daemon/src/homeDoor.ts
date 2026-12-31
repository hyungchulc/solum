import { randomBytes, randomUUID } from "node:crypto";
import type https from "node:https";
import type { Socket } from "node:net";
import { reasonOf, textOf, told, type DeviceHome, type Devices, type HomeReach, type SolumText } from "@solum/core";
import { homeCertificate, newHomeKey } from "./homeCertificate.js";
import { addressesNow, isWithin, lookAround, markOf, type HomeNetwork } from "./homeNetwork.js";
import { Brake, INBOX_SERVER_LIMITS } from "./inboxServer.js";

/** What is stricter here than at the port of this computer, because everybody in the network can knock. */
export const HOME_LIMITS = {
  /** Of all, and of one address. They are apart from those at the port of this computer, so nobody here can crowd out a device there. */
  connections: 64, each: 16,
  /** New connections of one address in a minute. A device that uses all its requests stays below. */
  opens: 240,
  /** Of how many addresses the tries are counted. */
  addresses: 512,
  handshakeMs: 5_000,
  /** How often the own addresses are looked at, and at the latest after how long the router too. */
  lookMs: 5_000, everyMs: 60_000,
  /** With no look for so long, the computer was asleep and can be anywhere. */
  asleepMs: 15_000,
  networks: 10,
} as const;

export interface HomeNetworkShown {
  /** Stands for exactly this network. */
  id: string;
  subnet: string; router: string; address: string;
  /** Whether Solum can tell this router from another one with the same numbers. */
  sure: boolean;
  /** Whether the user has said yes to it. */
  yes: boolean;
}
export interface HomeDoorStatus {
  /** Whether it takes requests now. */
  open: boolean;
  /** Where, such as `192.168.1.23:47824`. */
  at: string[];
  /** Where this computer is now. */
  networks: HomeNetworkShown[];
  problem?: { error: string; text?: SolumText };
}
/** One way in of the door, for as long as a request goes on. */
export interface HomeWay { host: string; strangers: Brake }

/**
 * The way in for the user's devices from the network at home, without anybody in between. It listens with TLS on the private address of this
 * computer in a network to which the user has said yes, on the port of the door and on no other, and only while the door is open. In every
 * other network it is closed until the user says yes there.
 */
export class HomeDoor {
  private readonly servers = new Map<string, { server: https.Server; port: number; subnet: string; pin: string }>();
  private readonly wires = new Map<string, { raw: Socket; from: string; device?: string }>();
  private readonly brakes = new Map<string, { opens: Brake; strangers: Brake }>();
  private here: HomeNetwork[] = [];
  private known?: { name: string; key: string; cert: string; pin: string };
  private problem?: Error;
  private timer?: NodeJS.Timeout;
  private looking?: Promise<void>;
  private lastTick = 0;
  private lastLook = 0;
  /** Since when the addresses are what they are. */
  private changedAt = 0;
  private addresses = "";
  private salt?: string;
  /** Tests have networks of their own. */
  look: () => Promise<HomeNetwork[]> = lookAround;
  addressesNow: () => string = addressesNow;

  constructor(private readonly devices: Devices, private readonly door: {
    /** Undefined while the door is closed. */
    port(): number | undefined;
    /** Work on the doors, one after the other. */
    oneByOne(work: () => Promise<void>): Promise<void>;
    make(tls: { key: string; cert: string }): https.Server;
  }) {}

  /** Missing while the way is switched off. */
  status(): HomeDoorStatus | undefined {
    if (!this.devices.home()?.on) return undefined;
    const text = textOf(this.problem);
    return { open: this.servers.size > 0, at: this.at(), networks: this.shown(this.here), ...(this.problem && { problem: { error: this.problem.message, ...(text && { text }) } }) };
  }

  /** For the code and for paired devices. Missing while the way is switched off, or its key is not there yet. */
  reach(): HomeReach | undefined { return this.devices.home()?.on && this.known ? { at: this.at(), key: this.known.pin } : undefined; }

  /** The networks of this moment, for the question to the user. */
  async networks(): Promise<HomeNetworkShown[]> { return this.shown(await this.see()); }

  /** The yes of the user to exactly this network. The way stays open in the others that have one. */
  async letIn(id: string): Promise<void> {
    if (this.door.port() === undefined) throw told(TypeError, "First let devices in.");
    // The router may have become known since the question. Then the yes is for this router, which is less than what was asked.
    const here = await this.see(), network = here.find((one) => this.mark(one) === id || this.mark(bare(one)) === id);
    if (!network) throw told(TypeError, "This computer is not in that network any more. Look again and say yes to the one that is shown.");
    const before = this.devices.home();
    let known = before && await this.load(before);
    if (!known) {
      const name = `home-${randomUUID()}`, key = newHomeKey();
      await this.devices.homeKeys.add(name, key);
      known = { name, ...homeCertificate(key) };
    }
    await this.door.oneByOne(async () => {
      if (this.door.port() === undefined) throw told(TypeError, "First let devices in.");
      const was = this.devices.home(), networks = [...new Set([...(was?.on ? was.networks : []), this.mark(network)])].slice(-HOME_LIMITS.networks);
      this.known = known;
      this.devices.setHome({ on: true, key: known.name, salt: this.saltNow(), networks });
      await this.settle(here);
      if (this.problem && !was?.on) { const { problem } = this; this.off(); throw problem; }
      this.begin();
    });
    // One that nobody has said yes to in the end, or from before a restore.
    void this.devices.homeKeys.removeUnused([known.name]).catch((error: Error) => console.error(error.message));
  }

  /** At once, and with every yes to a network. The key stays, so that paired devices know this computer again. */
  off(): void {
    const home = this.devices.home();
    if (home?.on) this.devices.setHome({ on: false, key: home.key, salt: home.salt, networks: [] });
    this.problem = undefined;
    this.stop();
  }

  /** The user has not changed anything, and the door closes with Solum. */
  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.shut();
    this.known = undefined;
    this.here = [];
  }

  /** At the start of Solum, when the way is on. */
  async start(): Promise<void> {
    if (!this.devices.home()?.on) return;
    this.begin();
    await this.watch(true);
  }

  private begin() {
    this.lastTick = Date.now();
    this.timer ??= setInterval(() => void this.watch(), HOME_LIMITS.lookMs).unref();
  }

  /** Looks where the computer is, and opens and closes by that. */
  watch(now = false): Promise<void> {
    return this.looking ??= this.lookAgain(now).catch((error: Error) => console.error(`The way in from the home network: ${error.message}`)).finally(() => { this.looking = undefined; });
  }

  private async lookAgain(now: boolean) {
    const home = this.devices.home(), at = Date.now();
    if (!home?.on) return;
    if (this.asleep()) { this.shut(); this.here = []; this.changedAt = at; now = true; }
    this.lastTick = at;
    const addresses = this.addressesNow();
    if (addresses !== this.addresses) { this.addresses = addresses; this.changedAt = at; now = true; }
    // The system knows the router only once something has gone through it. Until then this may be a network with a yes, and it is closed.
    const settling = at - this.changedAt < HOME_LIMITS.everyMs && !this.here.length || !this.servers.size && this.here.some(({ card }) => !card);
    if (!now && !settling && at - this.lastLook < HOME_LIMITS.everyMs) return;
    const here = await this.see();
    this.lastLook = Date.now();
    let problem: Error | undefined;
    // The keychain can wait for the person, so nothing else waits for it.
    const known = await this.load(home).catch((error: Error) => { problem = error; return undefined; });
    if (!known) problem ??= told(Error, "The key by which your devices know this computer is gone. Switch the way from your home network off and on again, and then pair your devices anew.");
    await this.door.oneByOne(async () => {
      if (this.devices.home()?.key !== home.key) return;
      this.known = known;
      await this.settle(here);
      this.problem ??= problem;
    });
  }

  private asleep() { return this.lastTick > 0 && Math.abs(Date.now() - this.lastTick) > HOME_LIMITS.asleepMs; }

  private async see(): Promise<HomeNetwork[]> {
    // A card that the system has forgotten for a moment is still that of the same router, as long as nothing else has changed. After a sleep nobody knows.
    const slept = this.asleep();
    return (await this.look()).map((network) => {
      const before = network.card || slept ? undefined : this.here.find((last) => isSame(last, network));
      return { ...network, ...(before?.card && { card: before.card }) };
    });
  }

  private async load({ key: name }: DeviceHome) {
    if (this.known?.name === name) return this.known;
    const key = await this.devices.homeKeys.get(name);
    return key === undefined ? undefined : { name, ...homeCertificate(key) };
  }

  /** Only for `oneByOne`: what is open is what may be, after it. */
  async settle(here = this.here): Promise<void> {
    const before = this.here;
    this.here = here;
    this.problem = undefined;
    // The router of a network with a yes has become known, and nothing else is different since the last look. From here on it is this one only.
    for (const one of here) {
      const home = this.devices.home(), vague = this.mark(bare(one)), exact = this.mark(one);
      if (home?.on && vague !== exact && home.networks.includes(vague) && before.some((last) => !last.card && isSame(last, one))) this.devices.setHome({ ...home, networks: [...new Set(home.networks.map((mark) => (mark === vague ? exact : mark)))] });
    }
    const home = this.devices.home(), port = this.door.port();
    if (!home?.on || port === undefined) return this.shut();
    const mine = here.filter((network) => home.networks.includes(this.mark(network)));
    for (const [address, one] of this.servers) if (one.port !== port || one.pin !== this.known?.pin || !mine.some((network) => network.address === address && network.subnet === one.subnet)) this.close(address);
    for (const network of mine) if (this.known && !this.servers.has(network.address)) await this.open(network, port, this.known).catch((error: Error) => { this.problem = error; });
    // One whose router is not known yet is not called another one.
    const other = mine.length ? undefined : here.find(({ card }) => card), id = other && this.mark(other);
    if (home.away?.id !== id) this.devices.setHome({ on: true, key: home.key, salt: home.salt, networks: home.networks, ...(id && { away: { id, since: new Date().toISOString() } }) });
  }

  private async open({ address, subnet }: HomeNetwork, port: number, { key, cert, pin }: { key: string; cert: string; pin: string }) {
    const server = this.door.make({ key, cert });
    server.on("connection", (raw: Socket) => this.take(raw, subnet));
    await new Promise<void>((resolve, reject) => {
      server.once("error", (error: NodeJS.ErrnoException) => reject(error.code === "EADDRINUSE" ? told(Error, "Another program uses port {port}. Choose another one.", { port })
        : told(Error, "The port for devices could not be opened: {reason}", { reason: reasonOf(error) })));
      server.listen({ port, host: address, exclusive: true }, resolve);
    });
    server.removeAllListeners("error").on("error", (error) => console.error(`The way in from the home network: ${error.message}`));
    // Solum can have ended meanwhile.
    if (this.door.port() === undefined) server.close();
    else this.servers.set(address, { server, port, subnet, pin });
  }

  private at() { return [...this.servers].map(([address, { port }]) => `${address}:${port}`); }
  private saltNow() { return this.salt ??= this.devices.home()?.salt ?? randomBytes(16).toString("base64url"); }
  private mark(network: HomeNetwork) { return markOf(network, this.saltNow()); }
  private shown(here: HomeNetwork[]): HomeNetworkShown[] {
    const home = this.devices.home();
    return here.map((network) => ({ id: this.mark(network), subnet: network.subnet, router: network.router, address: network.address, sure: !!network.card, yes: !!home?.on && home.networks.includes(this.mark(network)) }));
  }

  private close(address: string) {
    const one = this.servers.get(address);
    this.servers.delete(address);
    one?.server.close();
    for (const [key, { raw }] of this.wires) if (key.startsWith(`${address} `)) raw.destroy();
  }
  private shut() { for (const address of [...this.servers.keys()]) this.close(address); }

  // What comes in

  /** The way that a request has come, while it is open. */
  wayOf(server: unknown, socket: Socket): HomeWay | undefined {
    const found = [...this.servers].find(([, one]) => one.server === server), wire = this.wires.get(keyOf(socket));
    return found && wire && { host: `${found[0]}:${found[1].port}`, strangers: this.brakesOf(wire.from).strangers };
  }
  has(server: unknown): boolean { return [...this.servers.values()].some((one) => one.server === server); }

  /** The device has shown its token on this connection. */
  knows(socket: Socket, device: string) { const wire = this.wires.get(keyOf(socket)); if (wire) wire.device = device; }
  cut(device: string) { for (const one of this.wires.values()) if (one.device === device) one.raw.destroy(); }

  /** Before anything is read: only from this network itself, and never so many that the others have no room. */
  private take(raw: Socket, subnet: string) {
    const from = raw.remoteAddress ?? "", key = keyOf(raw), { wires } = this;
    raw.on("error", () => {});
    // Asleep until just now, so nobody knows yet where this is.
    if (this.asleep()) { raw.destroy(); void this.watch(); return; }
    if (!isWithin(subnet, from) || this.brakesOf(from).opens.hit()) { raw.destroy(); return; }
    const all = [...wires], own = all.filter(([, one]) => one.from === from), full = own.length >= HOME_LIMITS.each ? own : all.length >= HOME_LIMITS.connections ? all : [];
    // The oldest goes, strangers first. It is off the list at once: its end is told only later, and until then the next ones would choose it again.
    const oldest = full.find(([, { device }]) => !device) ?? full[0];
    if (oldest) { wires.delete(oldest[0]); oldest[1].raw.destroy(); }
    wires.set(key, { raw, from });
    raw.on("close", () => { if (wires.get(key)?.raw === raw) wires.delete(key); });
  }

  private brakesOf(from: string) {
    let brakes = this.brakes.get(from);
    if (!brakes) {
      if (this.brakes.size >= HOME_LIMITS.addresses) this.brakes.delete(this.brakes.keys().next().value!);
      this.brakes.set(from, brakes = { opens: new Brake(HOME_LIMITS.opens), strangers: new Brake(INBOX_SERVER_LIMITS.wrong) });
    }
    return brakes;
  }
}

const bare = ({ card: _, ...network }: HomeNetwork): HomeNetwork => network;
const isSame = (one: HomeNetwork, other: HomeNetwork) => one.address === other.address && one.subnet === other.subnet && one.router === other.router;
/** A connection by its two ends, because TLS has a socket of its own around the one that came in. */
const keyOf = (socket: Socket) => `${socket.localAddress} ${socket.remoteAddress} ${socket.remotePort}`;
