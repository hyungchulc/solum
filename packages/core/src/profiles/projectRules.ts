import type { OneDb } from "../db/oneDb.js";
import { withoutAccount } from "../models/accountIds.js";
import { providerOfChoice } from "../models/namedChoices.js";
import type { Destination } from "../models/providers.js";
import { type ProfileOverrides, ProjectProfileStore, readProfileFile } from "./projectProfiles.js";
import { TASK_PROGRAMS } from "./taskPrograms.js";

/**
 * What the user has set for one project. It only takes away from what the settings allow: private mode can be on here while it is off
 * there, and never the other way round, and a program that the settings do not have is not here either.
 */
export interface ProjectRules {
  privateMode: boolean;
  /** The programs that may work on its Tasks. Missing means every one that the settings allow. */
  programs?: string[];
}
const FREE: ProjectRules = { privateMode: false };
const kept = (db: OneDb) => db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'project_profiles'").get() !== undefined;

/** Rules that cannot be read let nobody work, because the user has set something. */
export function projectRules(db: OneDb, id: string): ProjectRules {
  if (!kept(db) || !db.sqlite.prepare("SELECT 1 FROM project_profiles WHERE id = ?").get(id)) return FREE;
  try {
    const { values } = new ProjectProfileStore(db).resolve(id);
    return { privateMode: values.privacy?.privateMode === true, ...(values.allowedProviders && { programs: values.allowedProviders }) };
  } catch {
    return { privateMode: true, programs: [] };
  }
}

/** Null when there is no such project. */
export function setProjectRules(db: OneDb, id: string, { privateMode, programs }: ProjectRules): ProjectRules | null {
  if (programs?.some((program) => !(TASK_PROGRAMS as readonly string[]).includes(program))) throw new TypeError("programs can only have programs that a Task can ask.");
  const store = new ProjectProfileStore(db);
  return db.transaction(() => {
    if (db.getRecord(id)?.type !== "project") return null;
    const { privacy, allowedProviders: _, ...rest } = store.get(id)?.overrides ?? {}, { privateMode: __, ...others } = privacy ?? {};
    const next = { ...others, ...(privateMode && { privateMode }) };
    store.saveForProject(id, { ...rest, ...(Object.keys(next).length && { privacy: next }), ...(programs && { allowedProviders: [...new Set(programs)] }) });
    return projectRules(db, id);
  });
}

/** Those rules as a file, in the form of `exportProfile`. Null when there is no such project. It holds what the project shows, its name and nothing else. */
export function projectRulesFile(db: OneDb, id: string): string | null {
  const record = db.getRecord(id);
  if (record?.type !== "project") return null;
  const { privateMode, programs } = projectRules(db, id), overrides: ProfileOverrides = { ...(privateMode && { privacy: { privateMode } }), ...(programs && { allowedProviders: programs }) };
  const name = [...record.title.replace(/[\x00-\x1f\x7f]+/g, " ").trim()].slice(0, 50).join("").trim() || "Project";
  return JSON.stringify({ format: "solum-project-profile", version: 1, name, overrides }, null, 2);
}
/** What of such a file counts for a project. Nothing is saved here. `more` says that the file also sets what no project has a use for yet. */
export function rulesInFile(json: string): { name: string; rules: ProjectRules; more: boolean } {
  const { name, overrides } = readProfileFile(json), { privacy, allowedProviders, ...others } = overrides, { privateMode, ...hidden } = privacy ?? {};
  if (typeof name !== "string") throw new TypeError("The profile file needs a name.");
  // A program that no Task can ask is not taken over. Without any of them in the list, none may work, as the file says.
  const programs = allowedProviders?.filter((program) => (TASK_PROGRAMS as readonly string[]).includes(program));
  return { name: name.trim().slice(0, 100), rules: { privateMode: privateMode === true, ...(programs && { programs }) }, more: Object.keys(others).length + Object.keys(hidden).length > 0 || programs?.length !== allowedProviders?.length };
}

/** What counts for a Task: that of every project it is part of, together. */
export function rulesForTask(db: OneDb, recordId: string): ProjectRules & { /** The projects that have set something. */ projects: string[] } {
  const all = db.sqlite.prepare("SELECT r.id, r.title FROM record_links l JOIN records r ON r.id = l.whole_id AND r.type = 'project' WHERE l.part_id = ? ORDER BY r.title").all(recordId)
    .map((row) => ({ title: row.title as string, ...projectRules(db, row.id as string) }));
  const limits = all.flatMap(({ programs }) => (programs ? [programs] : []));
  return {
    privateMode: all.some(({ privateMode }) => privateMode), projects: all.filter(({ privateMode, programs }) => privateMode || programs).map(({ title }) => title),
    ...(limits.length && { programs: limits.reduce((left, right) => left.filter((program) => right.includes(program))) }),
  };
}
export const mayWork = ({ programs }: ProjectRules, { model }: Destination): boolean => !programs || programs.includes(providerOfChoice(withoutAccount(model)));

const plain = (text: string) => text.replace(/\s+/g, " ").trim().normalize("NFKC").toLowerCase();
/** A message that names a private project is private itself. That is known here, before any model has said where the message belongs. */
export function namesPrivateProject(db: OneDb, message: string): boolean {
  if (!kept(db)) return false;
  const said = plain(message);
  return db.sqlite.prepare("SELECT r.id, r.title FROM project_profiles p JOIN records r ON r.id = p.id AND r.type = 'project'").all()
    .some((row) => plain(row.title as string).length > 1 && said.includes(plain(row.title as string)) && projectRules(db, row.id as string).privateMode);
}
