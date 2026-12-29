import { createHash } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { basename, isAbsolute, join, normalize, relative, sep, win32 } from "node:path";
import { told } from "../texts.js";
import { checkedPaths, isLeftover, SKILL_FILE, visible, type SkillFile } from "./skill.js";
import { readSkill } from "./skillFolders.js";
import { SourceError } from "./sources.js";

/** Where a skill comes from. */
export interface SkillSource {
  type: "github" | "folder" | "found";
  /** `owner/repository`, or a folder of this computer. */
  ref: string;
  /** The folder of the skill in it. Empty when it is the whole of it. */
  path: string;
  /** What the user has asked for: a branch, a tag or a commit. Without one it is the main branch. */
  branch?: string;
  /** What Solum has read, exactly. */
  commit?: string;
}
/** All skills in one place, for the user to choose from. */
export interface SkillFinds { source: SkillSource; paths: string[]; /** There are more than Solum lists. */ more?: true }

export interface SkillPlaces { api: string; raw: string }
export const GITHUB: SkillPlaces = { api: "https://api.github.com", raw: "https://raw.githubusercontent.com" };

const ANSWER_MS = 20_000, TREE_BYTES = 10 * 1024 * 1024, AT_ONCE = 6, MOST = 300, LOOKED_AT = 5_000, DEEPEST = 6;
const PLACE = "GitHub", COMMIT = /^[0-9a-f]{40}$/;

interface Entry { path: string; mode: string; type: string; sha: string; size: number }

const isGitHub = (text: string) => /^(https?:\/\/)?((www\.)?github\.com|raw\.githubusercontent\.com)\//i.test(text);

/** The parts of an address that the user has pasted, with the branch still in front of the path. */
function partsOf(text: string): { ref: string; rest: string[] } {
  const url = new URL(text.replace(/^(https?:\/\/)?/i, "https://"));
  const parts = url.pathname.split("/").filter(Boolean).map((part) => { try { return decodeURIComponent(part); } catch { return part; } }), [owner = "", repository = "", kind, ...more] = parts;
  const raw = /^raw\./i.test(url.hostname), rest = raw ? parts.slice(2) : more, name = repository.replace(/\.git$/, "");
  if (![owner, name].every((part) => /^[\w.-]{1,100}$/.test(part) && !/^\.+$/.test(part)) || (!raw && kind !== undefined && !["tree", "blob", "raw"].includes(kind)) || rest.some((part) => /^\.+$|[/\\\0]/.test(part)))
    throw told(TypeError, "This address of GitHub leads to no folder. Paste the one of a repository, of a folder in it or of a SKILL.md.");
  if (rest[0] === "refs" && /^(heads|tags)$/.test(rest[1] ?? "")) rest.splice(0, 2);
  if (rest.length > 1 && rest.at(-1) === SKILL_FILE) rest.pop();
  return { ref: `${owner}/${name}`, rest };
}

const encoded = (path: string) => path.split("/").map(encodeURIComponent).join("/");
const inside = (base: string, path: string) => !base || path === base || path.startsWith(`${base}/`);

/** Finds skills and reads them. GitHub gets the name of the repository and the paths, and nothing else. A folder is only read. */
export class SkillSources {
  /** The last list of files, so that choosing one of the skills in it asks GitHub no second time. */
  private last?: { key: string; base: string; entries: Entry[] };

  constructor(private readonly home: string, private readonly places: SkillPlaces = GITHUB) {}

  async find(given: string, signal?: AbortSignal): Promise<SkillFinds> {
    const text = given.trim();
    if (text.length > 2000) throw told(TypeError, "This is too long.");
    if (isGitHub(text)) return this.findOnGitHub(text, signal);
    const path = text === "~" || /^~[\\/]/.test(text) ? join(this.home, text.slice(1)) : text;
    if (!isAbsolute(path)) throw told(TypeError, "Paste an address on GitHub, or the whole path of a folder on this computer.");
    return this.findInFolder(normalize(basename(path) === SKILL_FILE ? join(path, "..") : path).replace(/(?<=.)[\\/]+$/, ""));
  }

  /** The files of one skill, and exactly where they come from. Without a commit it takes the newest one of its branch. */
  async read(source: SkillSource, signal?: AbortSignal): Promise<{ source: SkillSource; files: SkillFile[] }> {
    if (source.type !== "github") {
      return { source, files: readSkill(source.path ? join(source.ref, source.path) : source.ref, true) };
    }
    const commit = source.commit ?? await this.commitOf(source.ref, source.branch, signal);
    if (!commit) throw noSuch(source.ref);
    const known = { ...source, commit }, { ref, path } = known;
    const entries = (await this.entries(known, signal)).filter((entry) => inside(path, entry.path) && entry.type !== "tree").map((entry) => ({ ...entry, path: path ? entry.path.slice(path.length + 1) : entry.path }))
      .filter((entry) => !entry.path.split("/").some(isLeftover));
    if (!entries.some((entry) => entry.path === SKILL_FILE)) throw told(TypeError, "There is no SKILL.md in this folder.");
    for (const { path, mode } of entries) {
      if (mode === "120000") throw told(TypeError, "There is a link in this folder, and Solum follows none there: {file}", { file: path });
      if (mode !== "100644" && mode !== "100755") throw told(TypeError, "There is something in this folder that is no file: {file}", { file: path });
    }
    const paths = checkedPaths(entries), files: SkillFile[] = [], waiting = [...entries.entries()], stop = new AbortController(), both = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
    const work = async () => {
      for (let next = waiting.shift(); next; next = waiting.shift()) {
        const [at, { path: name, sha, size, mode }] = next, { status, bytes } = await get(`${this.places.raw}/${ref}/${commit}/${encoded(path ? `${path}/${name}` : name)}`, size, undefined, both);
        if (status !== 200) throw answered(status);
        // So this is what the commit stands for, whoever has sent it.
        if (createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex") !== sha) throw told(SourceError, "GitHub sent another content for {file} than the commit has.", { file: name });
        if (bytes.length < 1024 && bytes.toString("latin1").startsWith("version https://git-lfs.github.com/spec/")) throw told(TypeError, "GitHub keeps {file} in another place (Git LFS), so Solum cannot take this skill.", { file: name });
        files[at] = { path: paths[at]!, executable: mode === "100755", content: bytes };
      }
    };
    try { await Promise.all(Array.from({ length: AT_ONCE }, work)); } catch (error) { stop.abort(); throw error; }
    return { source: known, files };
  }

  private async findOnGitHub(text: string, signal?: AbortSignal): Promise<SkillFinds> {
    const { ref, rest } = partsOf(text);
    let commit: string | undefined, branch: string | undefined, path = "";
    if (!rest.length) commit = await this.commitOf(ref, undefined, signal);
    // The name of a branch can have "/" in it, and the address does not say where it ends.
    for (let end = 1; !commit && end <= Math.min(rest.length, 4); end++) {
      branch = rest.slice(0, end).join("/"); path = rest.slice(end).join("/");
      commit = await this.commitOf(ref, branch, signal);
    }
    if (!commit) throw noSuch(ref);
    const source: SkillSource = { type: "github", ref, path, commit, ...(branch && { branch }) };
    const found = (await this.entries(source, signal)).filter((entry) => entry.type === "blob" && inside(path, entry.path) && (entry.path === SKILL_FILE || entry.path.endsWith(`/${SKILL_FILE}`))).map((entry) => entry.path.slice(0, -SKILL_FILE.length - 1));
    return finds(source, found);
  }

  private findInFolder(folder: string): SkillFinds {
    const found: string[] = [];
    let seen = 0;
    const walk = (path: string, depth: number) => {
      const entries = readdirSync(path, { withFileTypes: true });
      if (entries.some((entry) => entry.name === SKILL_FILE && entry.isFile())) found.push(relative(folder, path).split(sep).join("/"));
      for (const entry of entries) if (entry.isDirectory() && entry.name !== ".git" && entry.name !== "node_modules" && depth < DEEPEST && ++seen < LOOKED_AT)
        try { walk(join(path, entry.name), depth + 1); } catch { /* A folder that others do not let us read has nothing for us. */ }
    };
    if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw told(TypeError, "There is no folder at {path}.", { path: folder });
    try { walk(folder, 0); } catch { throw told(TypeError, "Solum cannot read {file}.", { file: folder }); }
    return finds({ type: "folder", ref: folder, path: "" }, found);
  }

  private async commitOf(ref: string, branch = "HEAD", signal?: AbortSignal): Promise<string | undefined> {
    const { status, bytes } = await get(`${this.places.api}/repos/${ref}/commits/${encoded(branch)}`, 200, "application/vnd.github.sha", signal), commit = bytes.toString("latin1").trim();
    if (status === 404 || status === 409 || status === 422) return undefined;
    if (status !== 200 || !COMMIT.test(commit)) throw answered(status);
    return commit;
  }

  /** Every file in the folder of `source`, with paths from the top of the repository. */
  private async entries({ ref, commit, path }: SkillSource, signal?: AbortSignal): Promise<Entry[]> {
    const key = `${ref} ${commit}`;
    if (this.last?.key === key && inside(this.last.base, path)) return this.last.entries;
    let tree = commit!, base = "";
    for (const part of path ? path.split("/") : []) {
      const { entries } = await this.tree(ref, tree, false, signal), next = entries.find((entry) => entry.path === part && entry.type === "tree");
      if (!next) throw told(TypeError, "There is no folder at {path}.", { path: `${ref}/${path}` });
      tree = next.sha; base += `${base && "/"}${part}`;
    }
    const { entries, truncated } = await this.tree(ref, tree, true, signal);
    if (truncated) throw told(TypeError, "This repository is too large to look through. Paste the address of one folder in it.");
    this.last = { key, base, entries: entries.map((entry) => ({ ...entry, path: base ? `${base}/${entry.path}` : entry.path })) };
    return this.last.entries;
  }

  private async tree(ref: string, sha: string, all: boolean, signal?: AbortSignal): Promise<{ entries: Entry[]; truncated: boolean }> {
    const { status, bytes } = await get(`${this.places.api}/repos/${ref}/git/trees/${sha}${all ? "?recursive=1" : ""}`, TREE_BYTES, "application/vnd.github+json", signal);
    if (status !== 200) throw answered(status);
    let body: { tree?: unknown; truncated?: unknown };
    try { body = JSON.parse(bytes.toString("utf8")) as typeof body; } catch { throw silent(); }
    if (!Array.isArray(body?.tree)) throw silent();
    const entries = (body.tree as Partial<Entry>[]).map((entry) => ({ path: String(entry?.path ?? ""), mode: String(entry?.mode), type: String(entry?.type), sha: String(entry?.sha), size: Number(entry?.size ?? 0) }));
    if (!entries.every(({ path, sha, size }) => path && COMMIT.test(sha) && Number.isSafeInteger(size) && size >= 0)) throw silent();
    return { entries, truncated: body.truncated === true };
  }
}

function finds(source: SkillSource, all: string[]): SkillFinds {
  // The user chooses by these names, so they have to be what they look like.
  const found = all.filter((path) => visible(path) === path);
  if (!found.length) throw told(TypeError, "There is no SKILL.md in this folder.");
  return { source, paths: found.sort().slice(0, MOST), ...(found.length > MOST && { more: true as const }) };
}

const silent = () => told(SourceError, "{place} cannot be reached, or it gave no answer that Solum can read.", { place: PLACE });
const answered = (status: number) => told(SourceError, "{place} answered with error {status}.", { place: PLACE, status });
const noSuch = (ref: string) => told(TypeError, "GitHub shows no repository {name} without a sign-in, or not this branch.", { name: ref });

/** `most` is what is expected at most. More is cut off, and an error. */
async function get(address: string, most: number, accept?: string, signal?: AbortSignal): Promise<{ status: number; bytes: Buffer }> {
  const late = AbortSignal.timeout(ANSWER_MS);
  try {
    const answer = await fetch(address, { headers: { ...(accept && { Accept: accept }), "User-Agent": "solum" }, redirect: "manual", signal: signal ? AbortSignal.any([signal, late]) : late });
    if (!answer.ok) {
      void answer.body?.cancel();
      if ((answer.status === 403 || answer.status === 429) && answer.headers.get("x-ratelimit-remaining") === "0") {
        const minutes = Math.min(60, Math.max(1, Math.ceil((Number(answer.headers.get("x-ratelimit-reset")) * 1000 - Date.now()) / 60_000) || 60));
        throw told(SourceError, "GitHub answers only some questions per hour without a sign-in. Try it again in {count} minutes.", { count: minutes });
      }
      return { status: answer.status, bytes: Buffer.alloc(0) };
    }
    const parts: Uint8Array[] = [], reader = answer.body?.getReader();
    for (let size = 0; reader;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > most) { void reader.cancel(); throw told(SourceError, "{place} sent more than Solum takes.", { place: PLACE }); }
      parts.push(value);
    }
    return { status: answer.status, bytes: Buffer.concat(parts) };
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof SourceError) throw error;
    throw silent();
  }
}

/** A source as the app sends it back, or as it stands in a backup. */
export function checkedSource({ type, ref, path, branch, commit }: SkillSource): SkillSource {
  const parts = [path, branch].flatMap((one) => (one ? one.split("/") : []));
  if (parts.some((part) => !part || /^\.+$|[\\\0]/.test(part)) || (commit !== undefined && !COMMIT.test(commit))) throw new TypeError("This is no source of a skill.");
  if (type === "github" ? !/^[\w.-]{1,100}\/[\w.-]{1,100}$/.test(ref) || ref.split("/").some((part) => /^\.+$/.test(part)) || !commit : !isAbsolute(ref) && !win32.isAbsolute(ref)) throw new TypeError("This is no source of a skill.");
  return { type, ref, path, ...(branch && { branch }), ...(type === "github" && commit && { commit }) };
}

