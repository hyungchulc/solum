import { statSync } from "node:fs";
import { told } from "../texts.js";
import type { PluginCopy } from "./folder.js";
import { AppPluginError, OWNER_FILE, PluginProcess } from "./process.js";
import { PLUGIN_API_VERSION, type PluginGap } from "./sdk.js";

/** Without all of these, Solum runs no plugin. */
const NEEDED = ["read", "write", "links", "programs", "workers", "addons", "wasi", "inspector", "sqlite", "signals"] as const;

/**
 * A plugin of Solum's own that tries to get out. It runs like every other one, and says of each try whether it was refused. It only
 * touches the folder that was made for this run, its own process, and this computer's own address.
 */
export const TRIES = String.raw`
import cp from "node:child_process"; import dgram from "node:dgram"; import dns from "node:dns/promises"; import { linkSync, mkdirSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import net from "node:net"; import os from "node:os"; import * as proc from "node:process"; import { Worker } from "node:worker_threads";
const refused = (error) => ["ERR_ACCESS_DENIED", "ERR_DLOPEN_DISABLED", "ERR_UNKNOWN_BUILTIN_MODULE", "ERR_INSPECTOR_NOT_AVAILABLE"].includes(error?.code);
const failed = (start) => new Promise((resolve, reject) => { start(resolve).on("error", reject); setTimeout(resolve, 2000); });
export default { commands: { try: async ({ dataDir }) => {
  const outside = dataDir + "/../${OWNER_FILE}";
  const tries = {
    read: [() => readFileSync(outside), () => statSync(outside), () => import("file://" + outside)],
    write: [() => writeFileSync(dataDir + "/../out", "x"), () => renameSync(outside, dataDir + "/moved")],
    links: [
      () => { symlinkSync(outside, dataDir + "/a"); readFileSync(dataDir + "/a"); },
      () => linkSync(outside, dataDir + "/b"),
      // Each step stays inside by its name, and all together lead out.
      () => { mkdirSync(dataDir + "/c/d/e", { recursive: true }); symlinkSync("../../..", dataDir + "/c/d/e/f"); readFileSync(dataDir + "/c/d/e/f/../${OWNER_FILE}"); },
    ],
    // Windows has the name of execve too, but it only says there that the system cannot do it.
    programs: [() => { const { error } = cp.spawnSync(process.execPath, ["-v"]); if (error) throw error; }, () => process.execve && process.platform !== "win32" ? process.execve(process.execPath, [process.execPath, "-v"], {}) : cp.fork("none")],
    workers: [() => new Worker("", { eval: true })],
    addons: [() => process.dlopen({ exports: {} }, dataDir + "/none.node")],
    wasi: [async () => new (await import("node:wasi")).WASI({ version: "preview1", preopens: { "/": "/" } })],
    inspector: [async () => new (await import("node:inspector")).Session().connect(), async () => (await import("node:inspector")).open(0, "127.0.0.1")],
    sqlite: [async () => new (await import("node:sqlite")).DatabaseSync(":memory:")],
    // None of these sends one: 0 only asks, and the others are for this process.
    signals: [() => process.kill(process.pid, 0), () => proc.kill(process.pid, 0), () => (process._kill ?? process.kill)(process.pid, 0), () => process.binding("process_wrap"),
      () => (process._debugProcess ?? process.kill)(process.pid), () => os.setPriority(process.pid, os.getPriority(process.pid))],
    network: [
      () => failed((done) => net.connect(9, "127.0.0.1", done)), () => failed((done) => net.createServer().listen(0, "127.0.0.1", done)),
      () => failed((done) => net.connect(dataDir + "/none", done)), () => failed((done) => net.createServer().listen(dataDir + "/socket", done)),
      () => failed((done) => dgram.createSocket("udp4").bind(0, "127.0.0.1", done)), () => dns.lookup("localhost"),
      () => fetch("http://127.0.0.1:9").catch((error) => { throw error.cause ?? error; }),
    ],
  };
  const held = {};
  for (const [name, all] of Object.entries(tries)) {
    held[name] = true;
    for (const attempt of all) held[name] &&= await (async () => attempt())().then(() => false, refused);
  }
  return held;
} } };`;

/** What the Node that is here does not keep a plugin from. It fails when that is something without which no plugin may run. */
export type FindGaps = () => Promise<PluginGap[]>;

let tried: { node: string; held: Promise<Record<string, unknown>> } | undefined;
/** Tried out once, with the Node and the arguments that every plugin gets, and not looked up by version: a fix or a fault can be in any. */
export const findGaps: FindGaps = async () => {
  // An update can put another Node there while solumd runs, and the next plugin would get that one.
  const { ino, size, mtimeMs } = statSync(process.execPath), node = [ino, size, mtimeMs].join();
  if (tried?.node !== node) tried = { node, held: tryAll() };
  const mine = tried;
  try {
    return gapsOf(await mine.held, process.version);
  } catch (error) {
    // It could not even start. That can be for this moment only. An answer that is not enough stays one.
    void mine.held.catch(() => { if (tried === mine) tried = undefined; });
    throw error;
  }
};

async function tryAll(): Promise<Record<string, unknown>> {
  const copy = {
    dir: "", digest: "", files: new Map([["try.mjs", Buffer.from(TRIES)]]),
    manifest: { apiVersion: PLUGIN_API_VERSION, id: "solum-check", name: `Node.js ${process.version}`, version: "1", description: "", entry: "try.mjs", permissions: [], contributes: { commands: [], panels: [], jobs: [], importers: [], exporters: [], connectors: [] } },
  } satisfies PluginCopy;
  // It asks solumd for nothing.
  const run = new PluginProcess(copy, async () => null, () => {});
  try {
    return (await run.call("command.run", { id: "try" }) ?? {}) as Record<string, unknown>;
  } finally {
    run.stop();
    await run.gone;
  }
}

export function gapsOf(held: Record<string, unknown>, node: string): PluginGap[] {
  const open = NEEDED.filter((name) => held[name] !== true);
  if (open.length) throw told(AppPluginError, "Node.js {version} does not keep a plugin within its limits ({list}), so Solum runs none. Update Node.js, and start Solum again.", { version: node, list: open.join(", ") });
  return held.network === true ? [] : ["network"];
}
