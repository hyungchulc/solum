import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { runnable } from "../../../scripts/testing/stand-in.mjs";
import { FileHelper } from "./fileHelper.js";

/**
 * A stand-in for the program of the Mac app that reads files, with the answers of that. What it finds in a file stands in the file itself as
 * JSON, behind the bytes that say what kind it is. `waits` names a file here that has to be there before it goes on.
 */
const PROGRAM = `#!${process.execPath}
const fs = require("node:fs");
const all = fs.readFileSync(0), line = all.indexOf(10), [version, what, kind, ...more] = JSON.parse(all.subarray(0, line)), there = kind === "sound" || kind === "film";
const file = there ? fs.readFileSync(more[0]) : all.subarray(line + 1), at = file.indexOf('{"'), said = at < 0 ? {} : JSON.parse(file.subarray(at));
fs.appendFileSync(__dirname + "/log", JSON.stringify({ argv: process.argv.slice(2), version, what, kind, more, pid: process.pid, env: Object.keys(process.env) }) + "\\n");
const part = (letter, body = Buffer.alloc(0)) => { const head = Buffer.alloc(5); head.write(letter, "latin1"); head.writeUInt32LE(body.length, 1); fs.writeSync(1, Buffer.concat([head, body])); };
const facts = (value) => part("F", Buffer.from(JSON.stringify(value))), jpeg = (text) => part("J", Buffer.concat([Buffer.from([255, 216, 255, 224]), Buffer.from(text)]));
const wait = () => { while (said.waits && !fs.existsSync(__dirname + "/" + said.waits)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10); };
if (said.hangs) { setInterval(() => {}, 1000); return; }
if (said.end) { facts({ end: said.end }); return; }
const pages = said.pages ?? [];
if (kind === "picture") { jpeg("Upright: " + (said.shows ?? "nothing")); if (said.dies) process.exit(3); if (more[2]) { wait(); facts({ text: said.words ?? "" }); } }
else {
  wait();
  if (kind === "pdf") { facts({ pages: said.count ?? pages.length }); pages.forEach((page, index) => facts({ page: index + 1, text: page.looked ?? page, ...(page.looked !== undefined && { looked: true }) })); }
  if (kind === "pages") for (const number of more[2]) if (pages[number - 1] === undefined) part("J"); else jpeg("Page " + number);
  if (kind === "document") facts({ text: said.text ?? "" });
  if (kind === "sound") {
    facts({ seconds: said.seconds, film: !!said.film, made: said.made });
    if (said.silent) { facts({ end: "silent" }); return; }
    for (let left = Math.min(said.seconds, more[1]) * 32000; left > 0; left -= 256000) part("S", Buffer.alloc(Math.min(left, 256000), 1));
  }
  if (kind === "film") for (const second of more[3]) jpeg("At " + second);
}
facts({ end: "done" });
`;

/** Puts the stand-in into this folder. */
export function readingProgram(dir: string, patience?: number) {
  mkdirSync(dir, { recursive: true });
  const path = runnable(join(dir, "reader"), PROGRAM), log = join(dir, "log"), state = { trusted: true };
  return {
    helper: new FileHelper({ path, current: () => state.trusted }, patience),
    /** It is not the program any more that came with the app. */
    swap: () => { state.trusted = false; },
    /** What it was asked, one after the other. */
    log: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []).map((line) => JSON.parse(line) as { argv: string[]; version: number; what: string; kind: string; more: unknown[]; pid: number; env: string[] }),
    /** Lets everything go on that waits for this. */
    go: (name: string) => writeFileSync(join(dir, name), ""),
  };
}
interface Said { end?: string; hangs?: true; waits?: string; dies?: true }
/** Made-up files, each with what the stand-in finds in it. */
export const madePicture = (said: Said & { shows?: string; words?: string }) => Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from(JSON.stringify(said))]);
export const madePdf = (pages: (string | { looked: string })[], said: Said & { count?: number } = {}) => Buffer.from(`%PDF-1.7\n${JSON.stringify({ pages, ...said })}`);
/** `film`: it also has something to look at. `silent`: nothing to hear at all. */
export const madeSound = (seconds: number, { film, ...said }: Said & { film?: true; silent?: true; made?: string } = {}) => Buffer.concat([Buffer.from(film ? "\0\0\0\x18ftypisom\0\0\0\0" : "ID3\x03\0\0\0\0", "latin1"), Buffer.from(JSON.stringify({ seconds, ...(film && { film }), ...said }))]);
export const madeRtf = (text: string) => Buffer.from(`{\\rtf1 ${JSON.stringify({ text })}`);

/** A small real PNG of one color, that says where it was taken. */
export function smallPng(comment = "Taken at 37.57, 126.98"): Buffer {
  const chunk = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type), data]), size = Buffer.alloc(4), check = Buffer.alloc(4); size.writeUInt32BE(data.length); check.writeUInt32BE(crc32(body)); return Buffer.concat([size, body, check]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(1, 0); head.writeUInt32BE(1, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("tEXt", Buffer.from(`Comment\0${comment}`)), chunk("IDAT", deflateSync(Buffer.from([0, 200, 30, 30]))), chunk("IEND", Buffer.alloc(0))]);
}
