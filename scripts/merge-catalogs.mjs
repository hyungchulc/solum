#!/usr/bin/env node
// Merges the locale catalogs by key, and keeps the new rows of a branch together (#473).
// Every branch adds its texts at the end of the same three files, so nearly every merge makes the others conflict
// there although no text differs. A row is found by its key here, never by its line.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { HOT_FILES } from "./hot-files.mjs";

const CATALOGS = HOT_FILES.find((group) => group.id === "locale-catalogs").paths;
const ROW = /\s*(("(?:[^"\\]|\\.)*")\s*:\s*"(?:[^"\\]|\\.)*")\s*(?:,|(?=\/\/)|$)(\s*\/\/.*)?/y;
const MARKER = /^(<{7}|\|{7}|={7}|>{7})( |$)/m;
// The lines around the rows. They have an entry like a row, so that a change of them is not lost either.
const HEAD = "the first lines", FOOT = "the last lines";
const isRow = (key) => key.startsWith("\"");

/** What the user has to settle: nothing was written then, or only marked. */
class ByHand extends Error {}

/** One spelling for each key, as `\u2026` and `…` are the same one. */
const spelled = (key) => { try { return JSON.stringify(JSON.parse(key)); } catch { return key; } };

/** The rows of a line as `[key, text]`, each text as a line of its own; empty for a line that is anything else. */
export function rowsOf(line) {
  const rows = [], text = line.trimEnd();
  for (ROW.lastIndex = 0; ROW.lastIndex < text.length;) {
    const match = ROW.exec(text);
    if (!match) return [];
    rows.push([spelled(match[2]), `  ${match[1]},${match[3] ?? ""}`]);
  }
  return rows;
}

/**
 * The rows and comments of a catalog by key, and its lines with the keys on each. It says which line it cannot
 * read, because a row that it does not know would be lost.
 */
export function parseCatalog(text, name) {
  // The closing brace may stand behind the last row, where an earlier merge has left it.
  const lines = text.replace(/^(\s*".*\S)\s*(\} (?:as const|satisfies .*))$/m, "$1\n$2").split("\n");
  const start = lines.findIndex((line) => /^export const \w+ = \{\s*$/.test(line));
  const end = lines.findIndex((line, i) => i > start && line.startsWith("}"));
  if (start < 0 || end < 0) throw new ByHand(`${name}: this is not a catalog, "export const ... = {" up to "}"`);
  const entries = new Map([[HEAD, lines.slice(0, start + 1).join("\n")]]), layout = [];
  for (let i = start + 1; i < end; i++) {
    const line = lines[i], comment = line.trim();
    const found = comment.startsWith("//") ? [[comment, line.trimEnd()]] : rowsOf(line);
    if (comment && !found.length) throw new ByHand(`${name}: line ${i + 1} has no whole row: ${comment.slice(0, 80)}`);
    for (const [key, value] of found) {
      if (isRow(key) && entries.has(key) && entries.get(key) !== value) throw new ByHand(`${name}: ${key} is in it twice, with different texts`);
      entries.set(key, value);
    }
    layout.push({ line, keys: found.map(([key]) => key) });
  }
  entries.set(FOOT, lines.slice(end).join("\n"));
  return { entries, layout };
}

/** One row of a three-way merge: what stays of it, `undefined` when it goes, or both sides when they disagree. */
export function settleRow(base, ours, theirs) {
  if (ours === theirs) return ours;
  if (base === undefined) return ours === undefined ? theirs : theirs === undefined ? ours : { ours, theirs };
  if (ours === undefined || theirs === undefined) return undefined;
  return ours === base ? theirs : theirs === base ? ours : { ours, theirs };
}

/** The three-way merge by key: the rows that stay, the keys that both sides changed, and changes of a row that the other side took out. */
export function mergeEntries(bases, ours, theirs) {
  const entries = new Map(), both = [], gone = [];
  for (const key of new Set([...ours.keys(), ...theirs.keys()])) {
    const o = ours.get(key), t = theirs.get(key);
    const all = bases.map((base) => settleRow(base.get(key), o, t));
    // Two branches that merged each other have two bases. Where these lead to different ends, it is not ours to say.
    const settled = all.every((one) => one === all[0]) ? all[0] : { ours: o, theirs: t };
    if (settled === undefined) {
      if (bases.some((base) => base.get(key) !== (o ?? t))) gone.push(key);
    } else if (typeof settled === "object") {
      both.push(key);
      entries.set(key, ["<<<<<<< HEAD", ...(o ? [o] : []), "=======", ...(t ? [t] : []), ">>>>>>> MERGE_HEAD"].join("\n"));
    } else entries.set(key, settled);
  }
  return { entries, both, gone };
}

/** The row after which the new rows of this branch go: another one for every branch, and the same one each time. Never the last row, where others add. */
export function placeFor(branch, mains) {
  const [first, ...rest] = mains.map(({ layout }) => new Set(layout.flatMap(({ keys }) => keys.slice(-1)).filter(isRow).slice(0, -1)));
  const rank = (key) => createHash("sha256").update(`${branch}\0${key}`).digest("hex");
  let best = null;
  for (const key of first) if (rest.every((keys) => keys.has(key)) && (!best || rank(key) < best.rank)) best = { key, rank: rank(key) };
  return best?.key ?? null;
}

/** The catalog in the order of main, with the rows that main does not have as one block after `place`. */
export function writeCatalog(main, entries, place) {
  const own = [...entries].filter(([key]) => key !== HEAD && key !== FOOT && !main.entries.has(key)).map(([, text]) => text);
  const lines = [entries.get(HEAD)];
  for (const { line, keys } of main.layout) {
    // The line as it stands where nothing on it changed, so that the branch differs from main only in its own rows.
    if (keys.every((key) => entries.get(key) === main.entries.get(key)) && (place || !keys.length)) lines.push(line);
    else lines.push(...keys.filter((key) => entries.has(key)).map((key) => entries.get(key)));
    if (keys.includes(place)) lines.push(...own);
  }
  if (!place) lines.push(...own);
  return { text: [...lines, entries.get(FOOT)].join("\n"), own: own.length };
}

/** The keys that are not in all catalogs, each with the catalogs that lack it. */
export function missingKeys(catalogs) {
  const all = new Set(catalogs.flatMap(({ entries }) => [...entries.keys()].filter(isRow)));
  return [...all].map((key) => ({ key, not: catalogs.filter(({ entries }) => !entries.has(key)).map(({ name }) => name) })).filter(({ not }) => not.length);
}

const USAGE = `Usage: node scripts/merge-catalogs.mjs [--place] [options]

In the middle of a "git merge": settles en.ts, ko.ts and ja.ts by key where git left
conflict markers, puts the new rows of this branch as one block at a place that comes from
the branch name, and stages the three files. A row that one side took out goes. A row that
both sides changed differently is named and stays marked: choose one, then run it again.

  --place            outside of a merge: only move the new rows of this branch to their block
  --base <ref>       the branch that this one goes to (default: origin/main)
  --branch <name>    the name that the place comes from (default: the current branch)
  -h, --help         show this message

It checks at the end that the three files have exactly the same keys.
Exit codes: 0 settled, 1 something is left to settle by hand, 2 usage or git error.`;

function main(argv) {
  const options = { place: false, base: "origin/main", branch: "" };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "-h" || argv[i] === "--help") { console.log(USAGE); return 0; }
    if (argv[i] === "--place") options.place = true;
    else if ((argv[i] === "--base" || argv[i] === "--branch") && argv[i + 1]) { options[argv[i].slice(2)] = argv[i + 1]; i++; }
    else { console.error(`unknown or incomplete argument: ${argv[i]}\n\n${USAGE}`); return 2; }
  }
  let root = process.cwd();
  const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  const words = (...args) => git(...args).split("\n").filter(Boolean);
  try {
    root = git("rev-parse", "--show-toplevel").trim();
    const heads = ["HEAD"];
    try { heads.push(git("rev-parse", "-q", "--verify", "MERGE_HEAD").trim()); } catch { /* no merge */ }
    const merging = heads.length === 2;
    if (merging && options.place) throw new Error("a merge is in progress: run it without --place, it moves the rows too");
    if (!merging && !options.place) throw new Error("no merge is in progress: use --place to only move the new rows of this branch");
    if (merging && readFileSync(git("rev-parse", "--path-format=absolute", "--git-path", "MERGE_HEAD").trim(), "utf8").trim().includes("\n")) throw new Error("a merge of more than two branches is not one for this script");
    const branch = options.branch || git("branch", "--show-current").trim();
    if (!branch) throw new Error("no branch is checked out: name one with --branch");

    // What this branch and main have in common after the merge. Compared with that, only the block is new.
    const common = words("merge-base", options.base, ...heads)[0];
    const at = (commit, path) => parseCatalog(git("show", `${commit}:${path}`), `${basename(path)} of ${commit.slice(0, 8)}`);
    const mains = CATALOGS.map((path) => at(common, path));
    const bases = merging ? words("merge-base", "--all", ...heads) : [];

    const catalogs = CATALOGS.map((path) => {
      const name = basename(path), text = readFileSync(join(root, path), "utf8");
      // Without markers it is what git or the user has made of it, and that counts.
      if (!MARKER.test(text)) return { name, path, ...parseCatalog(text, name), both: [], gone: [] };
      if (!merging) throw new ByHand(`${name}: it has conflict markers, and this is no "git merge". Settle them by hand`);
      const sides = [...heads, ...bases].map((commit) => at(commit, path).entries);
      const byHand = text.split("\n").flatMap(rowsOf).find((found) => sides.every((side) => side.get(found[0]) !== found[1]));
      if (byHand) throw new ByHand(`${name}: it has conflict markers, and also ${byHand[0]} with a text that is on neither side. Settle the markers by hand, so that it is not lost, and run this again`);
      return { name, path, ...mergeEntries(sides.slice(2), sides[0], sides[1]) };
    });

    const place = placeFor(branch, mains), problems = [];
    const written = catalogs.map((catalog, i) => writeCatalog(mains[i], catalog.entries, place));
    catalogs.forEach(({ name, path, both, gone }, i) => {
      writeFileSync(join(root, path), written[i].text);
      console.log(`${name}: ${written[i].own} new line(s) of ${branch} after ${place ?? "the last row"}`);
      for (const key of gone) console.log(`${name}: ${key} is gone, one side took it out. The other side had changed it`);
      for (const key of both) problems.push(`${name}: ${key} was changed on both sides. Both are in the file, with markers: choose one, then run this again`);
    });
    for (const { key, not } of missingKeys(catalogs)) problems.push(`${key} is not in ${not.join(", ")}`);
    if (problems.length) throw new ByHand(problems.join("\n"));
    if (merging) git("add", "--", ...CATALOGS);
    console.log(`The three catalogs have the same ${[...catalogs[0].entries.keys()].filter(isRow).length} keys.`);
    return 0;
  } catch (error) {
    console.error(String(error.stderr || error.message).trim());
    return error instanceof ByHand ? 1 : 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
