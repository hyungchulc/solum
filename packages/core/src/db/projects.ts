import { randomUUID } from "node:crypto";
import type { ToolStep } from "../models/chatTools.js";
import { told } from "../texts.js";
import type { OneDbRecord } from "../types.js";
import { Conversations, type ConversationTurn } from "./conversations.js";
import type { OneDb } from "./oneDb.js";
import { setPartOf } from "./recordLinks.js";
import { RecordTrash } from "./recordTrash.js";

/** What a model gets to know of a project that is there, and nothing else of it. */
export interface ProjectChoice { id: string; title: string; goal: string; /** The only programs that may work on its Tasks, when the user has set that. */ onlyWorkers?: string[] }
export interface ProjectChoices {
  projects: ProjectChoice[];
  /** There are others that are not in the list, so a model that misses one must not take its place for free. */
  more: boolean;
}
/** One of the list, by its id, or a new one. */
export type ProjectDecision = { id: string } | { title: string; goal: string };
/**
 * Where a message of the chat belongs. It is kept with the message itself and says what is so now: Undo and a move write it again.
 * It is a place only. It starts nothing and permits nothing.
 */
export interface KeptProject {
  receiptId: string;
  /** Missing while the message is in no project. */
  id?: string;
  title: string;
  /** This message made the project. */
  made?: true;
  /** Nothing was made, because a project with this name was there already and the model did not name that one. */
  same?: true;
}

export interface ProjectMessage { turnId: number; receiptId: string; message: string; at: string }
export interface ProjectSources {
  records: { id: string; title: string; type: OneDbRecord["type"] }[];
  memory: { system: string; path: string; title: string }[];
  web: { url: string; title: string }[];
}
export interface ProjectView {
  project: OneDbRecord;
  /** What is part of it, newest change first. */
  parts: OneDbRecord[];
  /** The messages that belong to it, newest first. */
  messages: ProjectMessage[];
  /** What the answers to these messages were given. */
  sources: ProjectSources;
  lastActivityAt: string;
}

export const PROJECT_LIMITS = { choices: 12, title: 120, goal: 400, shownGoal: 160 } as const;
const MESSAGES = 50, SHOWN = 200;
const cut = (text: string, length: number) => [...text].slice(0, length).join("");
const line = (text: string) => text.replace(/[\s\p{C}]+/gu, " ").trim();
const nameOf = (title: string) => line(title).normalize("NFKC").toLowerCase();
/** The messages with a project, wherever they are. An imported one says nothing of this workspace. */
const TURNS = "FROM conversation_turns t, json_each(t.tools) step WHERE t.tools LIKE '%\"keep_project\"%' AND t.imported = 0 AND json_extract(step.value, '$.server') = 'Solum' AND json_extract(step.value, '$.tool') = 'keep_project'";
const stepOf = (project: KeptProject): ToolStep => ({ server: "Solum", tool: "keep_project", input: { title: project.title }, outcome: project.id ? "answered" : "unused", text: "", project });

/**
 * Durable projects. A project is a record of One DB, what belongs to it is part of it there, and which messages belong to it is
 * kept with these messages. So a copy, a restore, another device and the trash know it all without a table of their own.
 */
export class Projects {
  constructor(private readonly db: OneDb) { new Conversations(db); }

  private open(id: string): OneDbRecord | null {
    const record = this.db.getRecord(id);
    return record?.type === "project" && record.status !== "archived" ? record : null;
  }
  /** When a message was last put in each project. */
  private said(): Map<string, string> {
    return new Map(this.db.sqlite.prepare(`SELECT json_extract(step.value, '$.project.id') AS id, max(t.created_at) AS at ${TURNS} AND json_extract(step.value, '$.project.id') IS NOT NULL GROUP BY 1`).all()
      .map((row) => [row.id as string, row.at as string]));
  }

  /** The projects that are going on, those that the message names first and then the ones worked on last. */
  choices(message: string): ProjectChoices {
    const said = this.said(), text = nameOf(message);
    const rows = this.db.sqlite.prepare(`SELECT id, title, body, max(updated_at, coalesce((SELECT max(max(part.updated_at, l.created_at)) FROM record_links l JOIN records part ON part.id = l.part_id WHERE l.whole_id = records.id), '')) AS at
      FROM records WHERE type = 'project' AND status NOT IN ('done', 'archived')`).all()
      .map((row) => ({ id: row.id as string, title: line(row.title as string), goal: row.body as string, at: [row.at as string, said.get(row.id as string) ?? ""].sort()[1]!, named: text.includes(nameOf(row.title as string)) }))
      .sort((a, b) => Number(b.named) - Number(a.named) || b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
    return {
      projects: rows.slice(0, PROJECT_LIMITS.choices).map(({ id, title, goal }) => ({ id, title: cut(title, PROJECT_LIMITS.title), goal: cut(line(goal.trim().split("\n")[0]!), PROJECT_LIMITS.shownGoal) })),
      more: rows.length > PROJECT_LIMITS.choices,
    };
  }

  /**
   * What the message gets, for the turn that is written in the same transaction. Nothing when the project is gone or closed by now.
   * A new one with the name of one that is there is not made and not guessed at: the user says which one it is.
   */
  keep(decision: ProjectDecision, taskRecordId?: string): ToolStep | undefined {
    if (!this.db.sqlite.isTransaction) throw new Error("A project is kept together with its message.");
    const receiptId = randomUUID();
    let project: OneDbRecord | null, made = false;
    if ("id" in decision) {
      project = this.open(decision.id);
      if (project?.status === "done") project = null;
    }
    else {
      const name = nameOf(decision.title);
      if (this.db.sqlite.prepare("SELECT title FROM records WHERE type = 'project' AND status <> 'archived'").all().some((row) => nameOf(row.title as string) === name))
        return stepOf({ receiptId, title: decision.title, same: true });
      project = this.db.createRecord({ type: "project", title: decision.title, body: decision.goal, status: "todo", provenance: "tool_output" });
      made = true;
    }
    if (!project) return;
    if (taskRecordId) setPartOf(this.db, taskRecordId, project.id, true);
    return stepOf({ receiptId, id: project.id, title: project.title, ...(made && { made }) });
  }

  /**
   * Puts a message and the Task that came of it in another project, or in none. A project that this message made goes to the trash
   * when nothing else is in it and nobody has changed it, and `remove` is asked before. Null when there is no such message.
   */
  place(receiptId: string, to: string | null, actor: string, remove: (id: string) => void): { project: KeptProject; removed: boolean } | null {
    return this.db.transaction(() => {
      const row = this.db.sqlite.prepare(`SELECT t.id, t.tools ${TURNS} AND json_extract(step.value, '$.project.receiptId') = ?`).get(receiptId);
      if (!row) return null;
      const tools = JSON.parse(row.tools as string) as ToolStep[], before = tools.find(({ project }) => project?.receiptId === receiptId)!.project!;
      if ((before.id ?? null) === to) return { project: before, removed: false };
      const target = to === null ? null : this.open(to);
      if (to !== null && !target) throw told(Error, "Stale choice: this project is not there any more, or it is archived. Nothing was changed.");
      const task = tools.find(({ taskProposal }) => taskProposal)?.taskProposal?.recordId;
      if (task && before.id) {
        setPartOf(this.db, task, before.id, false);
        // Also when that project is in the trash, so that it does not bring the Task back in when it comes back.
        this.db.sqlite.prepare("DELETE FROM trash_links WHERE part_id = ? AND whole_id = ?").run(task, before.id);
      }
      if (task && target) setPartOf(this.db, task, target.id, true);
      const project: KeptProject = { receiptId, ...(target && { id: target.id }), title: target?.title ?? before.title };
      this.db.sqlite.prepare("UPDATE conversation_turns SET tools = ? WHERE id = ?")
        .run(JSON.stringify(tools.map((step) => step.project?.receiptId === receiptId ? stepOf(project) : step)), row.id!);
      if (!before.made || !before.id || !this.untouched(before.id)) return { project, removed: false };
      remove(before.id);
      return { project, removed: new RecordTrash(this.db).put(before.id, actor) };
    });
  }
  /** The project is private from now on, so what was said in it until now is covered in later requests like what comes next. */
  cover(id: string): void {
    this.db.sqlite.prepare(`UPDATE conversation_turns SET private_mode = 1 WHERE private_mode = 0 AND (id IN (SELECT t.id ${TURNS} AND json_extract(step.value, '$.project.id') = ?1)
      OR id IN (SELECT t.id FROM conversation_turns t, json_each(t.tools) step WHERE t.tools LIKE '%"taskAnswer"%' AND json_extract(step.value, '$.taskAnswer.recordId') IN (SELECT part_id FROM record_links WHERE whole_id = ?1)))`).run(id);
  }
  private untouched(id: string): boolean {
    const record = this.db.getRecord(id);
    return !!record && record.updatedAt === record.createdAt && !["record_changes WHERE record_id = ?1", "attachments WHERE record_id = ?1", "bookmarks WHERE record_id = ?1", "record_links WHERE part_id = ?1 OR whole_id = ?1"]
      .some((from) => this.db.sqlite.prepare(`SELECT 1 FROM ${from} LIMIT 1`).get(id)) && !this.said().has(id);
  }

  view(id: string): ProjectView | null {
    const project = this.db.getRecord(id);
    if (project?.type !== "project") return null;
    const parts = this.db.sqlite.prepare("SELECT part_id FROM record_links WHERE whole_id = ?").all(id).flatMap((row) => this.db.getRecord(row.part_id as string) ?? [])
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const turns = this.db.sqlite.prepare(`SELECT t.id, t.message, t.created_at, t.web, t.memory_context, t.record_context, json_extract(step.value, '$.project.receiptId') AS receipt ${TURNS}
      AND json_extract(step.value, '$.project.id') = ? ORDER BY t.id DESC LIMIT ${MESSAGES}`).all(id);
    const records = new Map<string, ProjectSources["records"][number]>(), memory = new Map<string, ProjectSources["memory"][number]>(), web = new Map<string, ProjectSources["web"][number]>();
    const read = <T>(raw: unknown) => typeof raw === "string" ? JSON.parse(raw) as T | null : null;
    for (const turn of turns) {
      for (const { recordId, title, type } of read<ConversationTurn["recordContext"]>(turn.record_context)?.sources ?? []) if (!records.has(recordId) && recordId !== id) records.set(recordId, { id: recordId, title, type });
      for (const { system, path, title } of read<ConversationTurn["memoryContext"]>(turn.memory_context)?.sources ?? []) if (!memory.has(system + "\n" + path)) memory.set(system + "\n" + path, { system, path, title });
      for (const { url, title } of read<ConversationTurn["web"]>(turn.web)?.pages ?? []) if (!web.has(url)) web.set(url, { url, title });
    }
    const links = this.db.sqlite.prepare("SELECT max(created_at) AS at FROM record_links WHERE whole_id = ?").get(id)?.at as string | null;
    return {
      project, parts,
      messages: turns.map((turn) => ({ turnId: turn.id as number, receiptId: turn.receipt as string, message: cut(line(turn.message as string), SHOWN), at: turn.created_at as string })),
      sources: { records: [...records.values()], memory: [...memory.values()], web: [...web.values()] },
      lastActivityAt: [project.updatedAt, links ?? "", ...parts.map(({ updatedAt }) => updatedAt), ...turns.map((turn) => turn.created_at as string)].sort().at(-1)!,
    };
  }
}
