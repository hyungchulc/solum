import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type { OneDb } from "../db/oneDb.js";
import { Conversations } from "../db/conversations.js";
import { told } from "../texts.js";
import { ForestError, runForest, type ForestRunner } from "./agentForest.js";

/** Where Solum is an agent of a forest. A restore takes it out, so that chats go nowhere without a new yes. */
export const FOREST_AGENT_KEY = "memory.forestAgent";

export const FOREST_CHOICES = { conversations: ["all", "asked", "none"], keeper: ["other", "nobody"] } as const;

/** The user's answers to `forest setup`. It asks for each of them, and nobody else answers one. */
export interface ForestAnswers {
  root: string;
  name: string;
  /** Whether Solum reads the trees of the other agents, too. */
  main: boolean;
  conversations: (typeof FOREST_CHOICES.conversations)[number];
  /** Whether chats from before today come in. Not asked with `none`. */
  earlier?: boolean;
  /** Who writes the daily record and files it. Solum cannot do that yet. */
  keeper: (typeof FOREST_CHOICES.keeper)[number];
  /** For a new forest. Without one it takes that of this computer. */
  timezone?: string;
}

/** What `forest setup` would write. `digest` stands for exactly this, with these answers. */
export interface ForestPreview {
  isNew: boolean;
  agent: { id: string; name: string };
  /** In the words of the forest. */
  changes: string[];
  digest: string;
}

export interface ForestAgentInfo {
  dir: string;
  id: string;
  name: string;
  main: boolean;
  conversations: ForestAnswers["conversations"];
  keeper: ForestAnswers["keeper"];
  /** Chats from before this moment stay out. */
  since: string;
}

export interface ForestCheck {
  name: string;
  state: "ok" | "todo" | "problem" | "skipped";
  /** In the words of the forest. */
  evidence: string;
}

type SetupAnswer = { next: "ask_owner"; questions: { key: string; question: string }[] } | { next: "done"; agent: ForestPreview["agent"]; new: boolean; changed: string[] };
type IntakeAnswer = { files: { read_to_end: boolean }[] };

/** Turns in one file for the forest. */
const BATCH = 200;

const versionOf = () => new Promise<string | null>((done) => {
  execFile("forest", ["--version"], { timeout: 10_000, windowsHide: true }, (error, stdout) => done(error ? null : /\d+\.\d+\S*/.exec(stdout)?.[0] ?? null));
});

/** Makes Solum an agent of a forest and brings its chats there, all of it through the `forest` command. */
export class ForestAgent {
  /** One file at a time, because the forest knows it by its name. */
  private bringing: Promise<number> | undefined;
  /** Why the last time failed. It is tried again with the next chat. */
  problem?: Error;

  constructor(
    private readonly db: OneDb,
    private readonly run: ForestRunner = runForest,
    readonly version: () => Promise<string | null> = versionOf,
    private readonly now: () => Date = () => new Date(),
  ) {
    // The turns are its table.
    void new Conversations(db);
  }

  info(): ForestAgentInfo | undefined {
    return this.db.getSetting<ForestAgentInfo>(FOREST_AGENT_KEY) ?? undefined;
  }

  /** The name to read a forest with, when Solum is an agent of it. */
  readerOf(dir: string): string | undefined {
    const info = this.info();
    return info && resolve(info.dir) === resolve(dir) ? info.id : undefined;
  }

  private setup({ root, name, main, conversations, earlier, keeper, timezone }: ForestAnswers, more: string[] = []): Promise<unknown> {
    // With "=", so that no answer can be read as an option.
    return this.run(["setup", "--json", `--root=${root}`, `--as=${name}`, `--main=${main ? "yes" : "no"}`, `--conversations=${conversations}`,
      ...(conversations === "none" ? [] : [`--earlier=${earlier ? "yes" : "no"}`]), `--keeper=${keeper}`, ...(timezone ? [`--timezone=${timezone}`] : []), ...more]);
  }

  /** What would be written. Writes nothing. */
  async preview(given: ForestAnswers): Promise<ForestPreview> {
    const answers = checked(given), answer = (await this.setup(answers, ["--dry-run"])) as SetupAnswer;
    // It has a question that is not answered by these, or one that Solum does not know.
    if (answer.next !== "done") throw told(TypeError, "The forest asks something else first: {question}", { question: answer.questions.map(({ question }) => question).join(" ") });
    const preview = { isNew: answer.new, agent: answer.agent, changes: answer.changed };
    return { ...preview, digest: createHash("sha256").update(JSON.stringify([answers, preview])).digest("hex") };
  }

  /** Sets it up when it would still write exactly what the user has seen. The folder is not connected by this. */
  async apply(given: ForestAnswers, digest: string): Promise<ForestAgentInfo> {
    const answers = checked(given), preview = await this.preview(answers);
    if (preview.digest !== digest) throw told(Error, "Stale preview: the forest would write something else now. Look at it again.");
    const at = this.now().toISOString(), answer = (await this.setup(answers)) as SetupAnswer;
    if (answer.next !== "done") throw new ForestError("Memory Forest did not set it up.");
    // So that it can be searched at once.
    await this.run(["index", "build", "--json", `--root=${answers.root}`]);
    // The same agent goes on from where it was. After a time without chats, those of that time stay out.
    const before = this.info(), same = before && before.dir === answers.root && before.id === answer.agent.id && before.conversations !== "none";
    const info: ForestAgentInfo = {
      dir: answers.root, id: answer.agent.id, name: answer.agent.name, main: answers.main, conversations: answers.conversations, keeper: answers.keeper,
      since: answers.earlier ? "" : (same && before.since) || at,
    };
    this.db.setSetting(FOREST_AGENT_KEY, info);
    return info;
  }

  /** From now on nothing goes there. What the forest has stays. */
  leave(): boolean {
    return this.db.sqlite.prepare("DELETE FROM settings WHERE key = ?").run(FOREST_AGENT_KEY).changes > 0;
  }

  /** Whether everything works, in the words of the forest. With `phrase`, it makes one that the user writes in a chat as the proof. */
  async doctor(phrase = false): Promise<{ result: string; checks: ForestCheck[]; phrase?: string }> {
    const { dir, name } = this.need();
    const { result, checks, phrase: words } = (await this.run(["doctor", "--json", `--root=${dir}`, `--as=${name}`, "--doors=commands", ...(phrase ? ["--phrase"] : [])])) as
      { result: string; checks: ForestCheck[]; phrase?: string };
    return { result, checks: checks.map(({ name: check, state, evidence }) => ({ name: check, state, evidence })), ...(words && { phrase: words }) };
  }

  private need(): ForestAgentInfo {
    const info = this.info();
    if (!info) throw told(TypeError, "Solum is not an agent of a forest yet.");
    return info;
  }

  /** Turns that the user wants in the forest and that are not there yet. One that is kept to models on this computer is never one. */
  private turns(info: ForestAgentInfo, limit: number) {
    if (info.conversations === "none") return [];
    return this.db.sqlite.prepare(`SELECT t.id, t.conversation_id AS chat, t.message, t.reply, t.created_at AS at FROM conversation_turns t JOIN conversations c ON c.id = t.conversation_id
      WHERE t.on_device = 0 AND c.on_device = 0 AND t.created_at >= ? AND t.forest IS NOT ? ${info.conversations === "asked" ? "AND c.forest = 1" : ""} ORDER BY t.id LIMIT ?`)
      .all(info.since, keyOf(info), limit) as { id: number; chat: string; message: string; reply: string; at: string }[];
  }

  waiting(): number {
    const info = this.info();
    return info ? this.turns(info, -1).length : 0;
  }

  /** Brings what waits into the lane of Solum. The forest knows each turn by its ID, so nothing is there twice. */
  bring(): Promise<number> {
    return this.bringing ??= this.bringAll().then((brought) => {
      delete this.problem;
      return brought;
    }, (error: Error) => {
      this.problem = error;
      throw error;
    }).finally(() => { this.bringing = undefined; });
  }

  private async bringAll(): Promise<number> {
    let brought = 0;
    for (;;) {
      // Asked again each time, because the user can leave in between.
      const info = this.info(), turns = info ? this.turns(info, BATCH) : [];
      if (!info || !turns.length) {
        // So that what came in is found.
        if (info && brought) await this.run(["index", "build", "--json", `--root=${info.dir}`]);
        return brought;
      }
      const folder = join(this.db.workspaceDir, "forest"), file = join(folder, `${info.id}.jsonl`);
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      try {
        // The words as they were said. The forest masks secrets when it takes them, so this must not stay.
        rmSync(file, { force: true });
        writeFileSync(file, turns.flatMap(({ id, chat, message, reply, at }) => [
          { at, session: chat, role: "owner", text: message, id: `${id}:u` }, { at, session: chat, role: "agent", text: reply, id: `${id}:a` },
        ]).map((line) => JSON.stringify(line) + "\n").join(""), { mode: 0o600, flag: "wx" });
        chmodSync(file, 0o600);
        const { files } = (await this.run(["intake", "--from=jsonl", `--as=${info.id}`, `--transcript=${file}`, "--once", `--root=${info.dir}`, "--json"])) as IntakeAnswer;
        if (files.length !== 1 || !files[0]!.read_to_end) throw told(ForestError, "The forest has not taken every message yet. Solum tries it again with the next one.");
        const mark = this.db.sqlite.prepare("UPDATE conversation_turns SET forest = ? WHERE id = ?");
        this.db.transaction(() => { for (const { id } of turns) mark.run(keyOf(info), id); });
        brought += turns.length;
      } finally {
        rmSync(file, { force: true });
      }
    }
  }
}

const keyOf = ({ dir, id }: ForestAgentInfo) => JSON.stringify([dir, id]);

function checked({ root, name, ...rest }: ForestAnswers): ForestAnswers {
  if (!isAbsolute(root.trim())) throw told(TypeError, "Give the whole path of the folder.");
  const title = name.trim();
  if (!title || title.length > 80) throw told(TypeError, "Give it a name with 80 characters at most.");
  return { ...rest, root: resolve(root.trim()), name: title };
}
