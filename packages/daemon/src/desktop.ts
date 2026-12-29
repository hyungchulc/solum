import { execFile } from "node:child_process";
import { mkdir, open, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { told } from "@solum/core";
import { InputError } from "./validate.js";

/**
 * The window of the packaged app opens no other page and takes no download, so what a browser would do there is done here: a link opens in
 * the user's own browser, and a file goes into their downloads. Only for what the user has clicked.
 */
export const DESKTOP = {
  downloads: () => path.join(os.homedir(), "Downloads"),
  /** The program of the system that opens an address. */
  open: process.platform === "darwin" ? "/usr/bin/open" : "xdg-open",
  /** Shows a file in its folder. Only the Finder is asked. */
  show: process.platform === "darwin" ? (file: string) => ["-R", file] : undefined,
};

const run = (args: string[]) => new Promise<void>((resolve, reject) => {
  const { open: program } = DESKTOP;
  execFile(program, args, { timeout: 15_000, windowsHide: true }, (error) => { if (error) reject(error); else resolve(); });
});

/** Web pages and mail addresses, and never a file, a program or an address with a password in it. */
export async function openLink(text: string): Promise<void> {
  const url = URL.canParse(text) ? new URL(text) : undefined;
  if (!url || !["https:", "http:", "mailto:"].includes(url.protocol) || url.username || url.password) throw new InputError("Only web pages and mail addresses can be opened.");
  await run([url.href]);
}

/** A name for a file in the folder of downloads, and nowhere else. */
function nameOf(text: string): string {
  const name = path.basename(text.normalize("NFC").replace(/[\p{Cc}\p{Cf}/\\:]/gu, "-")).replace(/^[.\s]+/, "").trim();
  if (!name || Buffer.byteLength(name) > 200) throw new InputError("name must be the name of a file.");
  return name;
}

/** Nothing that is there already is replaced. Gives the name that the file has got. */
export async function saveDownload(wanted: string, bytes: Uint8Array): Promise<string> {
  const { name, ext } = path.parse(nameOf(wanted)), folder = DESKTOP.downloads();
  await mkdir(folder, { recursive: true }).catch((error: Error) => { throw refused(wanted, error); });
  for (let i = 1; i <= 1_000; i++) {
    const free = i === 1 ? name + ext : `${name} ${i}${ext}`, place = path.join(folder, free);
    const file = await open(place, "wx", 0o600).catch((error: NodeJS.ErrnoException) => { if (error.code === "EEXIST") return undefined; throw refused(wanted, error); });
    if (!file) continue;
    try { await file.writeFile(bytes); } catch (error) { await rm(place, { force: true }).catch(() => {}); throw refused(wanted, error as Error); } finally { await file.close(); }
    // It is saved, also when the Finder does not come.
    if (DESKTOP.show) await run(DESKTOP.show(place)).catch((error: Error) => console.error(error.message));
    return free;
  }
  throw refused(wanted, new Error("EEXIST"));
}

const refused = (name: string, error: Error) => {
  const { code } = error as NodeJS.ErrnoException;
  return told(Error, "Solum could not save {name} in your downloads: {reason}", { name, reason: code === "EPERM" || code === "EACCES" ? { key: "macOS does not let Solum write there. Allow it in System Settings, under Privacy & Security, Files and Folders." } : code ?? error.message });
};
