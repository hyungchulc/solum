import type { MemoryProposal, ProvenanceTag } from "../types.js";
import { authorOf, NOBODY, THE_USER } from "./authors.js";

/** What Solum's own work signs with. An agent can call itself that too, so its provenance has to fit. */
const JOBS = { "solum-local": "highlights", "agent-history": "earlier_talks", "markdown-import": "notes", reprise_migration: "captures" } as const;
const JOB_PROVENANCE: readonly ProvenanceTag[] = ["file", "ocr", "tool_output"];
const APP = "desktop_ui";

/** Who made a change. `name` is what an agent calls itself, or which work of Solum it was. */
export interface VersionAuthor {
  by: "user" | "agent" | "job" | "unknown";
  name?: string;
  /** Somebody else wrote it, and the user said yes to it. */
  approved?: true;
}

/** A change of a page, with what it was before. */
export interface PageVersion extends VersionAuthor {
  revision: string;
  at: string;
  action: "created" | "changed" | "deleted" | "restored" | "imported";
  /** Whether there was a page before. */
  there: boolean;
  /** The page is as this change left it, so it can be undone without another look. */
  isNow: boolean;
  /** The page has the text from before this change already. */
  sameAsNow: boolean;
  /** Something other than Solum changed the page after this, and before the next change here. */
  changedOutside: boolean;
}

export interface PageVersionList {
  /** Newest first. */
  versions: PageVersion[];
  total: number;
}

/** Null stands for no page. */
export interface PageVersionText {
  before: string | null;
  /** Missing when another program changed the page right after, so that nobody has this text. */
  after?: string | null;
  now: string | null;
  isNow: boolean;
}

export interface DeletedPage extends VersionAuthor {
  path: string;
  title: string;
  /** Going back from this one brings the page back. */
  revision: string;
  at: string;
}

/** What `forget` would remove for good. */
export interface ForgetPlan {
  versions: number;
  /** Texts of decided proposals. */
  proposals: number;
  /** Pages that these versions are of. */
  pages: number;
  /** Of them, those in the trash. They cannot come back after this. */
  deletedPages: number;
  /** Lists of proposals that could not be read any more, and were put aside. */
  damagedLists: number;
  /** Files that nothing uses any more, such as of a save that was cut off. */
  otherFiles: number;
  /** Proposals that wait for the user. They stay, with their text. */
  waiting: number;
  oldest?: string;
  /** Stands for exactly these. */
  digest: string;
}

export interface Forgotten {
  versions: number;
  /** The proposals that have no text any more. */
  proposals: string[];
  filesLeft: number;
}

export interface MemoryVersions {
  list(path: string, limit?: number): Promise<PageVersionList>;
  text(path: string, revision: string): Promise<PageVersionText>;
  /** Pages in the trash, the last deleted first. */
  deleted(): Promise<DeletedPage[]>;
  /** Not a page that Solum writes itself, and would write again. */
  mayDelete(path: string): boolean;
  /** Only the page with the `pageHash` that the user has seen. Another one is refused with a StalePageError. */
  deletePage(path: string, seen: string, actor: string): Promise<{ revisionId: string }>;
  /** Of one page, or of all. Changes nothing. */
  forgetting(path?: string): Promise<ForgetPlan>;
  /** Exactly what `forgetting` listed under this digest, or nothing. */
  forget(digest: string, path?: string): Promise<Forgotten>;
}

/** What a file of a revision says, without the text. */
export interface Revision {
  id: string;
  path: string;
  at: string;
  parent: string;
  actor: string;
  provenance: ProvenanceTag;
  action: "changed" | "deleted" | "restored" | "imported";
  beforeHash: string;
  afterHash: string;
  title?: string;
  bytes: number;
}

/** Finder and Explorer take "Plan.md" and "plan.md" for one file, and a Mac writes "é" and "한" in parts. */
export function pageKey(path: string): string {
  const name = path.normalize("NFC");
  return process.platform === "darwin" || process.platform === "win32" ? name.toLowerCase() : name;
}

/** Oldest first. Two in the same millisecond go by which one came from the other. */
export function byTime(revisions: Revision[], newest: string): Revision[] {
  const parents = new Map(revisions.map(({ id, parent }) => [id, parent])), age = new Map<string, number>();
  for (let id: string | undefined = newest; id !== undefined && parents.has(id) && !age.has(id); id = parents.get(id)) age.set(id, age.size);
  return revisions.sort((a, b) => a.at.localeCompare(b.at) || (age.get(b.id) ?? 0) - (age.get(a.id) ?? 0));
}

export function versionAuthor({ actor, provenance }: Pick<Revision, "actor" | "provenance">, proposal?: MemoryProposal): VersionAuthor {
  const signed = proposal ?? { authorModel: actor, provenance }, author = authorOf(signed);
  if (author === THE_USER) return { by: "user" };
  const approved = proposal && actor === APP ? { approved: true as const } : {};
  const job = !("agent" in signed && signed.agent) && Object.hasOwn(JOBS, signed.authorModel) && JOB_PROVENANCE.includes(signed.provenance) ? JOBS[signed.authorModel as keyof typeof JOBS] : undefined;
  // Taking back the pages of earlier conversations is a press of the user.
  if (!proposal && actor === "agent-history") return { by: "user" };
  if (job) return { by: "job", name: job, ...approved };
  return { ...(author === NOBODY ? { by: "unknown" as const } : { by: "agent" as const, name: author }), ...approved };
}

/** What a decided proposal still needs of its evidence once its text is gone: where Solum's own imports find their pages again. An agent can write anything there. */
export const settledTexts = ({ provenance, evidenceRefs }: MemoryProposal): string[] => (provenance === "file" ? evidenceRefs : []);

export const decidedAt = ({ committedAt, rejectedAt, createdAt }: MemoryProposal): string => committedAt ?? rejectedAt ?? createdAt;
