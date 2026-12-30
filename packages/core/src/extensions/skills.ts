import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { OneDb } from "../db/oneDb.js";
import { told } from "../texts.js";
import { CLI_IDS, CLIS, commandOf, type CliId, type CliPlace } from "./clis.js";
import { EXTENSION_TABLES, note, saidOf, type Added, type ExtensionChoices, type Said, type TakenEntry } from "./extensions.js";
import { aboutSkill, checkedPaths, differences, digestOf, isSkillName, readFront, SKILL_FILE, SKILL_LIMITS, textOfFile, visible, type FileDifference, type SkillAbout, type SkillFile } from "./skill.js";
import { failed, folderPath, foldersFor, foldersOf, hasOwnGeminiHome, isSameFolder, keepSkill, lookAt, putSkill, readSkill, realOf, recoverSkill, SKILL_FOLDERS, skillsIn, spotOf, standingKey, takesOne, type Owner, type SkillFolderId, type Standing } from "./skillFolders.js";
import { checkedSource, type SkillFinds, type SkillSource, type SkillSources } from "./skillSources.js";

// The skill itself is one of the extensions, and its folders are their places. This has its files, so that Solum can write them again.
const TABLES = `
CREATE TABLE IF NOT EXISTS skill_files (
  extension_id TEXT NOT NULL REFERENCES extensions(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  executable INTEGER NOT NULL,
  content BLOB NOT NULL,
  PRIMARY KEY (extension_id, path)
);`;

export type SkillRequest =
  /** `skill` is what the user has looked at. `over` names folders in which something that is not Solum's may be replaced or removed. */
  | { action: "install"; skill: string; folders: SkillFolderId[]; over?: SkillFolderId[] }
  | { action: "write"; id: string; folders: SkillFolderId[]; over?: SkillFolderId[] }
  /** Another content for the same skill, in every folder where Solum has put it. */
  | { action: "update"; id: string; skill: string; over?: SkillFolderId[] }
  /** Without `folders` it leaves every folder and the list. */
  | { action: "remove"; id: string; folders?: SkillFolderId[]; over?: SkillFolderId[] };

/** What would happen in one folder. With a `problem`, nothing would. */
export interface PlannedSkill {
  folder: SkillFolderId;
  path: string;
  /** The CLIs on this computer that read it. */
  clis: string[];
  change: "add" | "replace" | "remove" | "none";
  problem?: Said;
  notes: Said[];
  /** The user could allow it for this folder. */
  canAllow?: true;
  /** Between what somebody else has made there and what Solum would write. */
  differences?: FileDifference[];
}

export interface SkillPreview {
  action: SkillRequest["action"];
  name: string;
  source: SkillSource;
  /** Missing when it only leaves. */
  about?: SkillAbout;
  /** For an update. */
  differences?: FileDifference[];
  changes: PlannedSkill[];
  notes: Said[];
  /** Stands for exactly this, and for the folders as they are now. */
  digest: string;
}

/** `old`: Solum's own, but not what the list has now. The others are the same as for a server. */
export type SkillPlaceState = "ok" | "old" | "gone" | "changed" | "failed" | "theirs" | "taken" | "absent";
export interface SkillPlace { folder: SkillFolderId; path: string; state: SkillPlaceState; problem?: Said }

export interface InstalledSkill {
  id: string;
  name: string;
  description: string;
  source: SkillSource;
  addedAt: string;
  leaving: boolean;
  places: SkillPlace[];
  notes: Said[];
}

/** A skill that a CLI has and the list does not. */
export interface FoundSkill { path: string; name: string; description?: string; /** Other ways to the same folder. */ also: string[]; clis: string[]; problem?: Said }

export interface SkillFolderInfo { id: SkillFolderId; path: string; clis: string[]; /** Whether a new skill is meant for it, by what the user has chosen for the CLIs. */ chosen: boolean; /** It is the same folder as this one. */ same?: SkillFolderId }
export interface SkillsState { folders: SkillFolderInfo[]; items: InstalledSkill[]; found: FoundSkill[] }
export interface SkillResult { folder: SkillFolderId; path: string; ok: boolean; problem?: Said; /** Where a copy of what somebody else had made is, also when the change has failed. */ copy?: string }

type OneFolder = { action: "remove"; id: string; folders: [SkillFolderId] };

const STALE = "Stale preview: something has changed since you looked at it. Nothing was written. Look at it again.";
const STOPPED = "Solum was stopped before this was done.";
const LOOKED_AT = 4;

interface Row { id: string; name: string; description: string; source: SkillSource; digest: string; addedAt: string; leaving: boolean }
/** `written` has the digests of what Solum has put there. There are two while it is being replaced. `here`: the path still leads to where that was. */
interface Known { file: string; here: boolean; written: string[]; state: "writing" | "written" | "failed" | "removing"; problem?: Said }
interface Looked { files: SkillFile[]; source: SkillSource }
interface Step extends PlannedSkill { before: Standing; mine: boolean; files?: SkillFile[] }

/**
 * Skills that the user has installed for all CLIs at once. Nothing outside the workspace is written without a preview that the user has
 * seen, and what somebody else has made or changed is replaced or removed only when the user allows it for that folder.
 */
export class Skills {
  /** What the user looks at now, by its key. Exactly this is written, and nothing is fetched again. */
  private readonly looked = new Map<string, Looked>();

  constructor(private readonly db: OneDb, private readonly place: CliPlace, private readonly sources: SkillSources, private readonly choices: () => ExtensionChoices, private readonly now: () => Date = () => new Date()) {
    db.sqlite.exec(EXTENSION_TABLES + TABLES);
    this.settle();
  }

  /** Reads the folders of the CLIs. The only thing it changes there is to put right what a stop of Solum has left. */
  async state(): Promise<SkillsState> {
    const here = await this.here(), { sync, out } = this.choices(), wanted = foldersFor(here.filter((cli) => sync && !out.includes(cli)), this.place);
    this.settle();
    const rows = this.rows(), names = new Set(rows.map(({ name }) => name));
    // The Gemini folder is its own only with GEMINI_CLI_HOME, or while something Solum put there remains.
    const hasGeminiPlace = rows.some((row) => this.known(row).has("gemini"));
    const folderIds = SKILL_FOLDERS.filter((id) => id !== "gemini" || hasOwnGeminiHome(this.place) || hasGeminiPlace);
    const folders = folderIds.map((id): SkillFolderInfo => {
      const path = folderPath(id, this.place), same = id !== "agents" && isSameFolder(path, folderPath("agents", this.place));
      return { id, path, clis: this.readers(path, here), chosen: sync && here.length > 0 && wanted.includes(id), ...(same && { same: "agents" as const }) };
    });
    const items = rows.map((row): InstalledSkill => {
      const known = this.known(row), { id, name, description, source, addedAt, leaving } = row;
      const places = folders.filter((folder) => !folder.same || known.has(folder.id)).map((folder) => this.show(row, folder.id, known.get(folder.id)));
      return { id, name, description, source, addedAt, leaving, places, notes: this.twice(name, here, []) };
    });
    const found = new Map<string, FoundSkill>();
    for (const folder of foldersOf(here, this.place)) for (const { path, real, name } of skillsIn(folder)) {
      const other = found.get(real), clis = this.readers(folder, here);
      if (other) { if (other.path !== path) other.also.push(path); other.clis = [...new Set([...other.clis, ...clis])]; continue; }
      const one = this.describe(path, name);
      if (!names.has(one.name)) found.set(real, { ...one, also: [], clis });
    }
    return { folders, items, found: [...found.values()] };
  }

  find(text: string, signal?: AbortSignal): Promise<SkillFinds> {
    return this.sources.find(text, signal);
  }

  /** Fetches one skill and keeps it for the preview. Writes nothing. */
  async look(source: SkillSource, signal?: AbortSignal): Promise<string> {
    return this.keep(await this.sources.read(source, signal));
  }

  /** Into the list, with nothing written anywhere. Where it was found it stays the user's own. */
  async take(path: string): Promise<string> {
    const found = (await this.state()).found.find((one) => one.path === path);
    if (!found) throw told(TypeError, "This skill is not there any more.");
    const files = readSkill(path, true), { secrets } = aboutSkill(files);
    // Here nobody looks at it first.
    if (secrets.length) throw told(TypeError, "There seems to be a key or a password in {files}, and Solum would keep it in its list and its backups. Look at the skill before you take it: Paste {folder} under Add.", { files: secrets.join(", "), folder: path });
    return this.db.transaction(() => this.insert({ files, source: { type: "found", ref: path, path: "" } }));
  }

  /** Whether there is something newer where it came from. Asks there only when the user does. */
  async check(id: string, signal?: AbortSignal): Promise<string | undefined> {
    const { commit, ...source } = this.row(id).source, latest = await this.sources.read(source, signal);
    if (aboutSkill(latest.files).digest === this.row(id).digest) return undefined;
    return this.keep(latest);
  }

  /** What Solum has written there is the user's own from now on. No file is touched. */
  release(id: string, folder: SkillFolderId): boolean {
    const gone = this.db.sqlite.prepare("DELETE FROM extension_places WHERE extension_id = ? AND target = ?").run(id, folder).changes > 0;
    this.settle();
    return gone;
  }

  async preview(request: SkillRequest): Promise<SkillPreview> {
    return this.plan(request, await this.here()).preview;
  }

  /** Does what the user has seen, if it would still be exactly that. Each folder is a try of its own. */
  async apply(request: SkillRequest, digest: string): Promise<{ id: string; results: SkillResult[] }> {
    // From here on nothing waits, so two of these cannot get in each other's way.
    return this.carryOut(request, digest, await this.here());
  }

  /** Everything of Solum's in the folders of the CLIs, each by itself. */
  async added(): Promise<Added<OneFolder>[]> {
    const here = await this.here();
    this.settle();
    const rows = this.rows();
    return SKILL_FOLDERS.flatMap((folder) => rows.filter((row) => this.known(row).has(folder)).map(({ id, name }): Added<OneFolder> => {
      const request: OneFolder = { action: "remove", id, folders: [folder] }, step = this.plan(request, here).steps[0]!, { clis, path, change, notes } = step;
      return { request, before: seenAt(step), entry: { kind: "skill", name, programs: clis, file: path, goes: change === "remove", notes } };
    }));
  }

  /** Takes out what goes in `seen`. Each is a try of its own, and one that is not as it was seen stays. */
  async takeOut(seen: Added<OneFolder>[]): Promise<TakenEntry[]> {
    const here = await this.here();
    return seen.filter(({ entry }) => entry.goes).map(({ entry: { kind, name, programs, file }, request, before }) => {
      let problem: Said | undefined;
      try {
        const { preview: { digest }, steps: [now] } = this.plan(request, here);
        if (now!.change !== "remove" || seenAt(now!) !== before) problem = note("{file} was changed by something else at this moment, so Solum has not touched it. Look at it again.", { file });
        else ({ problem } = this.carryOut(request, digest, here).results[0]!);
      } catch (error) {
        problem = saidOf(error as Error);
      }
      return { kind, name, programs, file, ok: !problem, ...(problem && { problem }) };
    });
  }

  private carryOut(request: SkillRequest, digest: string, here: CliId[]) {
    const { preview, steps } = this.plan(request, here);
    if (preview.digest !== digest) throw told(Error, STALE);
    const doing = steps.filter(({ change, problem }) => change !== "none" && !problem);
    if (request.action === "install" && !steps.some(({ problem }) => !problem)) throw told(TypeError, "Choose at least one folder for this skill.");
    const id = this.db.transaction(() => {
      const made = request.action === "install" ? this.insert(this.lookedAt(request.skill)) : request.id;
      if (request.action === "update") this.replace(made, this.lookedAt(request.skill));
      if (request.action === "remove" && !request.folders) this.db.sqlite.prepare("UPDATE extensions SET leaving = 1 WHERE id = ?").run(made);
      for (const { folder, path, change, files, before, mine } of doing) {
        if (change === "remove") this.mark(made, folder, "removing");
        else this.db.sqlite.prepare("INSERT OR REPLACE INTO extension_places (extension_id, target, file, real, written, state) VALUES (?, ?, ?, ?, ?, 'writing')")
          .run(made, folder, path, spotOf(path) ?? null, [digestOf(files!), ...(mine ? [before!.digest!] : [])].join(" "));
      }
      return made;
    });
    const results = doing.map(({ folder, path, change, files, before, mine }): SkillResult => {
      let copy: string | undefined;
      try {
        copy = before && !mine ? this.owner(path).keep(before.files!) : undefined;
        putSkill(path, files, before?.digest, this.owner(path, mine ? [before!.digest!] : []), () => {
          // Only now is it known when the folder around it is new. A stop from here on has to find it.
          if (files) this.db.sqlite.prepare("UPDATE extension_places SET real = ? WHERE extension_id = ? AND target = ?").run(spotOf(path) ?? null, id, folder);
        });
        if (change === "remove") this.release(id, folder); else this.mark(id, folder, "written", undefined, digestOf(files!));
        return { folder, path, ok: true, ...(copy && { copy }) };
      } catch (error) {
        const problem = saidOf(failed(path, error));
        this.mark(id, folder, change === "remove" ? "removing" : "failed", problem);
        return { folder, path, ok: false, problem, ...(copy && { copy }) };
      }
    });
    if (request.action === "remove") {
      // What somebody else has changed stays there, and is theirs.
      for (const { folder, change } of steps) if (change === "none") this.release(id, folder);
      this.settle();
    }
    if (request.action === "install" || request.action === "update") this.looked.delete(request.skill);
    return { id, results };
  }

  private plan(request: SkillRequest, here: CliId[]): { preview: SkillPreview; steps: Step[] } {
    const row = request.action === "install" ? undefined : this.row(request.id), known = row ? this.known(row) : new Map<SkillFolderId, Known>();
    const fresh = request.action === "install" || request.action === "update" ? this.lookedAt(request.skill) : undefined;
    const files = request.action === "remove" ? undefined : fresh?.files ?? this.files(row!.id), about = files && aboutSkill(files), name = row?.name ?? about!.name;
    if (request.action === "install") this.assertNew(name);
    if (about && about.name !== name) throw told(TypeError, "This skill is called {name} now. Install it as a new one, and remove the old one if you do not need it.", { name: about!.name });
    const folders = request.action === "install" || request.action === "write" ? request.folders : request.action === "remove" && request.folders ? request.folders : [...known.keys()];
    const steps = SKILL_FOLDERS.filter((id) => folders.includes(id)).map((id) => this.planFolder(id, name, known.get(id), files, !!request.over?.includes(id), here));
    const source = fresh?.source ?? row!.source, moved = (one: Step) => (one.problem ? [] : [{ path: one.path, there: one.change === "none" ? !!one.before : one.change !== "remove" }]);
    const changes = steps.map(({ before, mine, files, ...change }) => change);
    const preview = { action: request.action, name, source, ...(about && { about }), ...(request.action === "update" && { differences: differences(this.files(row!.id), files!) }), changes, notes: this.twice(name, here, steps.flatMap(moved)) };
    const digest = createHash("sha256").update(JSON.stringify([request, row ?? null, [...known], preview, steps.map(seenAt)])).digest("hex");
    return { preview: { ...preview, digest }, steps };
  }

  private planFolder(folder: SkillFolderId, name: string, known: Known | undefined, files: SkillFile[] | undefined, over: boolean, here: CliId[]): Step {
    const root = folderPath(folder, this.place), now = join(root, name), path = files ? now : known?.file ?? now, before = lookAt(path);
    const mine = known?.file === path && known.here && !!before?.digest && !before.problem && known.written.includes(before.digest);
    const step: Step = { folder, path, clis: this.readers(root, here), change: "none", notes: [], before, mine, ...(files && { files }) };
    const stop = (problem: Said, canAllow = false) => ({ ...step, problem, ...(canAllow && { canAllow: true as const }) });
    if (files && folder !== "agents" && isSameFolder(root, folderPath("agents", this.place))) return stop(note("It is the same folder as {folder}.", { folder: folderPath("agents", this.place) }));
    if (known && known.file !== path) step.notes.push(note("Solum wrote it into {old} before. That folder stays as it is.", { old: known.file }));
    if (!before) return files ? { ...step, change: "add" } : { ...step, notes: [note("It is not there any more.")] };
    if (files && before.digest === digestOf(files)) return { ...step, notes: [...step.notes, note(mine ? "It is there already." : "It is there already, and not from Solum.")] };
    if (before.problem) return files ? stop(saidOf(before.problem)) : { ...step, notes: [saidOf(before.problem), note("Somebody else has changed it there, so it stays.")] };
    if (mine) return { ...step, change: files ? "replace" : "remove" };
    const theirs = files ? { differences: differences(before.files!, files) } : {};
    if (over) return { ...step, ...theirs, change: files ? "replace" : "remove", notes: [...step.notes, note("What somebody else has made there goes away. Solum keeps a copy in the folder skill-copies of your workspace.")] };
    if (known?.file === path && !known.here) step.notes.push(note("The path leads to another folder than the one that Solum wrote into, which stays as it is."));
    if (!files) return { ...step, canAllow: true, notes: [...step.notes, note("Somebody else has changed it there, so it stays.")] };
    return { ...stop(note(known?.file === path ? "Somebody else has changed it there, so Solum does not write over it." : "There is another skill with this name, and not from Solum."), true), ...theirs };
  }

  /** The CLIs that would find a skill in more than one of their folders. `after` says how it will be in some. */
  private twice(name: string, here: CliId[], after: { path: string; there: boolean }[]): Said[] {
    return here.flatMap((cli) => {
      if (takesOne(cli)) return [];
      const folders = foldersOf([cli], this.place).filter((folder, index, all) => all.findIndex((one) => isSameFolder(one, folder)) === index && (after.find(({ path }) => path === join(folder, name))?.there ?? existsSync(join(folder, name, SKILL_FILE))));
      return folders.length > 1 ? [note("{cli} finds it in more than one folder, and can list it more than once: {folders}", { cli: CLIS[cli].name, folders: folders.join(", ") })] : [];
    });
  }

  private readers(folder: string, here: CliId[]): string[] {
    return here.filter((cli) => foldersOf([cli], this.place).some((one) => one === folder || isSameFolder(one, folder))).map((cli) => CLIS[cli].name);
  }

  private async here(): Promise<CliId[]> {
    const all = await Promise.all(CLI_IDS.map(async (id) => { const trace = CLIS[id].trace?.(this.place); return !!(await commandOf(CLIS[id], this.place)) || (trace !== undefined && existsSync(trace)); }));
    return CLI_IDS.filter((_, index) => all[index]);
  }

  private describe(path: string, name: string): { path: string; name: string; description?: string; problem?: Said } {
    const problem = (error: Error) => ({ path, name: visible(name), problem: saidOf(error) });
    let bytes: Buffer;
    try {
      const file = join(path, SKILL_FILE);
      if (statSync(file).size > SKILL_LIMITS.text) return problem(told(TypeError, "This SKILL.md is too long to be read here, so Solum does not take it."));
      bytes = readFileSync(file);
    } catch {
      return problem(told(TypeError, "Solum cannot read {file}.", { file: path }));
    }
    try {
      const text = textOfFile(bytes);
      if (text === undefined) throw told(TypeError, "Solum cannot read this SKILL.md as text.");
      const { name, description } = readFront(text);
      return { path, name, description };
    } catch (error) {
      return problem(error as Error);
    }
  }

  private show({ name, digest }: Row, folder: SkillFolderId, known?: Known): SkillPlace {
    const now = join(folderPath(folder, this.place), name), path = known?.file ?? now, there = lookAt(path), problem = there?.problem && { problem: saidOf(there.problem) };
    if (!known) return { folder, path, state: !there ? "absent" : there.digest === digest ? "theirs" : "taken", ...(there?.digest !== digest && problem) };
    const mine = known.here && !!there?.digest && !there.problem && known.written.includes(there.digest);
    if (known.state === "removing" && there) return { folder, path, state: mine ? "ok" : "changed", problem: known.problem ?? note(STOPPED) };
    if (mine && there.digest === digest) return { folder, path, state: "ok" };
    if (known.state === "failed" || known.state === "writing") return { folder, path, state: "failed", problem: known.problem ?? note(STOPPED) };
    return { folder, path, state: !there ? "gone" : mine ? "old" : "changed", ...problem };
  }

  private owner(path: string, written: string[] = []): Owner {
    return { written, keep: (files) => keepSkill(files, basename(path), this.db.workspaceDir, this.now()) };
  }

  /** After a stop in the middle of a change: puts the folder from before back, and brings the list up to what is there. */
  private settle(): void {
    for (const row of this.rows()) for (const [folder, known] of this.known(row)) {
      // The folder that the path leads to now has nothing of Solum in it.
      if (known.state !== "written" && known.here) try { recoverSkill(known.file, this.owner(known.file, known.written), known.state === "removing"); } catch { /* The state of the folder says what is wrong. */ }
      const there = known.state === "written" ? undefined : lookAt(known.file);
      if (known.state === "removing" && !there) this.db.sqlite.prepare("DELETE FROM extension_places WHERE extension_id = ? AND target = ?").run(row.id, folder);
      if (known.state === "writing" || known.state === "failed") {
        if (known.here && there?.digest === row.digest && !there.problem && known.written.includes(row.digest)) this.mark(row.id, folder, "written", undefined, row.digest);
        else if (known.state === "writing") this.mark(row.id, folder, "failed", note(STOPPED));
      }
    }
    this.db.sqlite.exec("DELETE FROM extensions WHERE kind = 'skill' AND leaving = 1 AND NOT EXISTS (SELECT 1 FROM extension_places WHERE extension_id = extensions.id)");
  }

  private keep({ files, source }: Looked): string {
    const { digest } = aboutSkill(files), key = createHash("sha256").update(JSON.stringify([digest, source])).digest("hex");
    this.looked.delete(key);
    this.looked.set(key, { files, source });
    for (const old of [...this.looked.keys()].slice(0, -LOOKED_AT)) this.looked.delete(old);
    return key;
  }

  private lookedAt(key: string): Looked {
    const looked = this.looked.get(key);
    if (!looked) throw told(Error, STALE);
    return looked;
  }

  // The list can come from a backup, and that from somebody else. So nothing in it is used that Solum would not have put there.
  private rows(): Row[] {
    const sourceOf = (text: string): SkillSource => { try { return checkedSource(JSON.parse(text) as SkillSource); } catch { return { type: "found", ref: "?", path: "" }; } };
    return this.db.sqlite.prepare("SELECT * FROM extensions WHERE kind = 'skill' ORDER BY name").all().map((row) => ({
      id: row.id as string, name: row.name as string, addedAt: row.added_at as string, leaving: row.leaving === 1, source: sourceOf(row.source as string),
      ...(JSON.parse(row.spec as string) as Pick<Row, "description" | "digest">),
    }));
  }

  private row(id: string): Row {
    const row = this.rows().find((one) => one.id === id);
    if (!row) throw told(TypeError, "This skill was removed meanwhile.");
    return row;
  }

  private files(id: string): SkillFile[] {
    const files = this.db.sqlite.prepare("SELECT path, executable, content FROM skill_files WHERE extension_id = ? ORDER BY path").all(id)
      .map(({ path, executable, content }) => ({ path: path as string, executable: executable === 1, content: Buffer.from(content as Uint8Array) }));
    checkedPaths(files.map(({ path, content }) => ({ path, size: content.length })));
    return files;
  }

  private known({ id, name }: Row): Map<SkillFolderId, Known> {
    const all = this.db.sqlite.prepare("SELECT * FROM extension_places WHERE extension_id = ?").all(id), isOurs = (file: string) => isSkillName(name) && basename(file) === name && basename(dirname(file)) === "skills";
    for (const { target, file } of all) if (!isOurs(file as string)) this.db.sqlite.prepare("DELETE FROM extension_places WHERE extension_id = ? AND target = ?").run(id, target as string);
    return new Map(all.filter(({ target, file }) => SKILL_FOLDERS.includes(target as SkillFolderId) && isOurs(file as string))
      .map(({ target, file, real, written, state, problem }) => [target as SkillFolderId, { file: file as string, here: !!real && spotOf(file as string) === real, written: (written as string).split(" "), state: state as Known["state"], ...(problem ? { problem: JSON.parse(problem as string) as Said } : {}) }]));
  }

  private mark(id: string, folder: SkillFolderId, state: Known["state"], problem?: Said, written?: string): void {
    this.db.sqlite.prepare("UPDATE extension_places SET state = ?, problem = ?, written = coalesce(?, written) WHERE extension_id = ? AND target = ?")
      .run(state, problem ? JSON.stringify(problem) : null, written ?? null, id, folder);
  }

  private assertNew(name: string): void {
    if (this.rows().some((row) => row.name === name)) throw told(TypeError, "There is a skill called {name} in the list already.", { name });
  }

  private insert({ files, source }: Looked): string {
    const { name, description, digest } = aboutSkill(files), id = randomUUID();
    this.assertNew(name);
    this.db.sqlite.prepare("INSERT INTO extensions (id, kind, name, title, source, spec, added_at) VALUES (?, 'skill', ?, ?, ?, ?, ?)")
      .run(id, name, name, JSON.stringify(source), JSON.stringify({ description, digest }), this.now().toISOString());
    this.store(id, files);
    return id;
  }

  private replace(id: string, { files, source }: Looked): void {
    const { description, digest } = aboutSkill(files);
    this.db.sqlite.prepare("UPDATE extensions SET source = ?, spec = ? WHERE id = ?").run(JSON.stringify(source), JSON.stringify({ description, digest }), id);
    this.db.sqlite.prepare("DELETE FROM skill_files WHERE extension_id = ?").run(id);
    this.store(id, files);
  }

  private store(id: string, files: SkillFile[]): void {
    const put = this.db.sqlite.prepare("INSERT INTO skill_files (extension_id, path, executable, content) VALUES (?, ?, ?, ?)");
    for (const { path, executable, content } of files) put.run(id, path, executable ? 1 : 0, content);
  }
}

/** Stands for what is in this place, and for where that really is. */
const seenAt = ({ path, before }: Step) => JSON.stringify([realOf(path), standingKey(before)]);
